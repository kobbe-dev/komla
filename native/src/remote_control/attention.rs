//! Agent state for the phone, from copies of agent hooks. The server keeps a `receiving` marker
//! fresh beside its own inbox under `helpers/companion/`, so every hook written on this host is
//! copied there too (see `mailbox.rs`); the server reads and removes those copies.

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use komla::PendingTerminalHook;
use serde::Deserialize;
use serde_json::{json, Value};

const RECEIVING_FILE: &str = "receiving";
const MAX_HOOK_BYTES: u64 = 256 * 1024;
const MAX_MESSAGE_CHARS: usize = 4096;
const MAX_SOURCE_CHARS: usize = 128;

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct TerminalAttention {
    pub(crate) kind: &'static str,
    pub(crate) source: String,
    pub(crate) message: Option<String>,
    pub(crate) updated_at: u64,
    delivery_id: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct TerminalAgentState {
    pub(crate) agent_active: bool,
    pub(crate) attention: Option<TerminalAttention>,
}

impl TerminalAttention {
    pub(crate) fn to_json(&self, terminal_id: &str) -> Value {
        let mut value = json!({
            "kind": self.kind,
            "source": self.source,
            "updatedAt": self.updated_at,
            "terminalId": terminal_id,
        });
        if let Some(message) = &self.message {
            value["message"] = Value::String(message.clone());
        }
        value
    }
}

fn truncate(text: &str, max_chars: usize) -> String {
    text.chars().take(max_chars).collect()
}

#[derive(Default)]
pub(crate) struct AttentionBoard {
    terminals: HashMap<String, TerminalAgentState>,
    seen: HashMap<String, VecDeque<String>>,
    inbox: Option<PathBuf>,
}

impl AttentionBoard {
    /// Rebuild before accepting clients. Pending copies may predate a newer turn
    /// written while the server was down, so the journal takes precedence.
    pub(crate) fn restore(inbox: &HookInbox, base: &Path) -> Self {
        inbox.mark_receiving();
        let mut board = Self {
            inbox: Some(inbox.dir.join("inbox")),
            ..Self::default()
        };
        for hook in inbox.drain() {
            board.apply(&hook, crate::clock::now_ms());
        }
        let journal = base
            .join("helpers")
            .join(crate::hook_journal::JOURNAL_DIRECTORY);
        for workspace in super::workspaces::read_workspaces(base) {
            for terminal in workspace.terminals {
                board.restore_terminal(&journal, &terminal.id);
            }
        }
        board
    }

    fn restore_terminal(&mut self, journal: &Path, id: &str) {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Entry {
            written_at_ms: u64,
            hook: PendingTerminalHook,
        }

        let dir = journal.join(crate::hook_journal::terminal_directory_name(id));
        let Ok(files) = fs::read_dir(dir) else { return };
        let mut entries = files
            .filter_map(Result::ok)
            .filter_map(|file| {
                let path = file.path();
                if path.extension()?.to_str()? != "json"
                    || !file.file_type().ok()?.is_file()
                    || file.metadata().ok()?.len() > MAX_HOOK_BYTES
                {
                    return None;
                }
                let entry: Entry = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
                (entry.hook.terminal_id == id).then_some((entry, file.file_name()))
            })
            .collect::<Vec<_>>();
        // Hooks can share a millisecond. Prompt first, then the journal's ordered names.
        entries.sort_by_key(|(entry, name)| {
            (
                entry.written_at_ms,
                entry.hook.kind != "prompt-submit",
                name.clone(),
            )
        });
        for (entry, _) in entries {
            self.apply(&entry.hook, entry.written_at_ms);
        }
        // Only live activity can confirm a spinner after a restart.
        if let Some(state) = self.terminals.get_mut(id) {
            state.agent_active = false;
        }
    }

    fn remember_seen(&mut self, terminal_id: &str, delivery_id: &str) {
        let recent = self.seen.entry(terminal_id.to_owned()).or_default();
        recent.retain(|id| id != delivery_id);
        recent.push_front(delivery_id.to_owned());
        recent.truncate(16);
    }

    pub(crate) fn get(&self, terminal_id: &str) -> TerminalAgentState {
        self.terminals.get(terminal_id).cloned().unwrap_or_default()
    }

    /// Applies one hook the way the desktop reads its kinds; returns whether anything changed.
    pub(crate) fn apply(&mut self, hook: &PendingTerminalHook, now: u64) -> bool {
        let before = self.get(&hook.terminal_id);
        let attention = |kind: &'static str| TerminalAttention {
            kind,
            source: truncate(&hook.source, MAX_SOURCE_CHARS),
            message: Some(hook.message.trim())
                .filter(|message| !message.is_empty())
                .map(|message| truncate(message, MAX_MESSAGE_CHARS)),
            updated_at: now,
            delivery_id: hook.delivery_id.clone(),
        };
        let mut after = match hook.kind.as_str() {
            "seen" => {
                let Some(id) = hook.hook_input["seen_delivery_id"].as_str() else {
                    return false;
                };
                self.remember_seen(&hook.terminal_id, id);
                if before
                    .attention
                    .as_ref()
                    .and_then(|a| a.delivery_id.as_deref())
                    != Some(id)
                {
                    return false;
                }
                TerminalAgentState {
                    attention: None,
                    ..before.clone()
                }
            }
            "prompt-submit" | "activity" => TerminalAgentState {
                agent_active: true,
                attention: None,
            },
            "turn-complete" => TerminalAgentState {
                agent_active: false,
                attention: Some(attention("turn-complete")),
            },
            "input-required" => TerminalAgentState {
                agent_active: false,
                attention: Some(attention("input-required")),
            },
            "generic" => TerminalAgentState {
                agent_active: before.agent_active,
                attention: Some(attention("generic")),
            },
            "error" => TerminalAgentState {
                agent_active: false,
                attention: Some(attention("error")),
            },
            "idle" => TerminalAgentState {
                agent_active: false,
                attention: before.attention.clone(),
            },
            "interrupted" => TerminalAgentState::default(),
            _ => return false,
        };
        if let Some(id) = after
            .attention
            .as_ref()
            .and_then(|a| a.delivery_id.as_ref())
        {
            if self
                .seen
                .get(&hook.terminal_id)
                .is_some_and(|ids| ids.contains(id))
            {
                after.attention = None;
            }
        }
        let changed = after != before;
        self.terminals.insert(hook.terminal_id.clone(), after);
        changed
    }

    /// The phone looked at the terminal, as viewing it on the desktop does.
    pub(crate) fn mark_viewed(&mut self, terminal_id: &str) -> bool {
        let Some(attention) = self
            .terminals
            .get_mut(terminal_id)
            .and_then(|state| state.attention.take())
        else {
            return false;
        };
        if let Some(id) = attention.delivery_id {
            self.remember_seen(terminal_id, &id);
            if let Some(inbox) = &self.inbox {
                crate::mailbox::relay_seen(inbox, terminal_id, &attention.source, &id);
            }
        }
        true
    }
}

/// The server's own folder beside the companions' (`helpers/companion/phone-<key>`).
pub(crate) struct HookInbox {
    dir: PathBuf,
}

impl HookInbox {
    pub(crate) fn new(dir: &Path) -> Self {
        Self {
            dir: dir.to_path_buf(),
        }
    }

    /// Keeps hook copies coming; the mailbox treats a marker under 30 s old as fresh.
    pub(crate) fn mark_receiving(&self) {
        let path = self.dir.join(RECEIVING_FILE);
        let marked = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&path)
            .and_then(|file| file.set_modified(SystemTime::now()));
        if let Err(error) = marked {
            eprintln!("could not mark the phone server as receiving hooks: {error}");
        }
    }

    /// Reads and removes every pending copy, oldest first.
    pub(crate) fn drain(&self) -> Vec<PendingTerminalHook> {
        let inbox = self.dir.join("inbox");
        let Ok(entries) = fs::read_dir(&inbox) else {
            return Vec::new();
        };
        let mut files = entries
            .filter_map(Result::ok)
            .filter(|entry| {
                entry.path().extension().and_then(|value| value.to_str()) == Some("json")
            })
            .filter_map(|entry| {
                if !entry.file_type().ok()?.is_file() {
                    return None;
                }
                let metadata = entry.metadata().ok()?;
                Some((metadata.modified().ok()?, entry.path()))
            })
            .collect::<Vec<_>>();
        files.sort();
        files
            .into_iter()
            .filter_map(|(_, path)| {
                // A hook can replace the same mailbox slot between reading and
                // deleting. Claim this copy first so a new one survives.
                let claim = path.with_extension("reading");
                fs::rename(path, &claim).ok()?;
                let hook = fs::metadata(&claim)
                    .is_ok_and(|m| m.len() <= MAX_HOOK_BYTES)
                    .then(|| fs::read(&claim).ok())
                    .flatten()
                    .and_then(|bytes| serde_json::from_slice::<PendingTerminalHook>(&bytes).ok());
                let _ = fs::remove_file(&claim);
                hook
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hook(terminal: &str, kind: &str, message: &str) -> PendingTerminalHook {
        PendingTerminalHook::new(
            terminal.to_owned(),
            "/w".to_owned(),
            kind.to_owned(),
            "claude-code".to_owned(),
            message.to_owned(),
            json!({}),
        )
    }

    #[test]
    fn hooks_drive_the_agent_state_the_phone_shows() {
        let mut board = AttentionBoard::default();

        assert!(board.apply(&hook("t", "prompt-submit", ""), 1));
        assert!(board.get("t").agent_active);
        assert!(board.apply(&hook("t", "input-required", " Allow npm test? "), 2));
        let state = board.get("t");
        assert!(!state.agent_active);
        let attention = state.attention.unwrap();
        assert_eq!(attention.kind, "input-required");
        assert_eq!(attention.message.as_deref(), Some("Allow npm test?"));
        assert_eq!(
            attention.to_json("t"),
            json!({
                "kind": "input-required",
                "source": "claude-code",
                "updatedAt": 2,
                "terminalId": "t",
                "message": "Allow npm test?",
            })
        );
        assert!(!board.apply(&hook("t", "unknown-kind", ""), 3));
        assert!(board.mark_viewed("t"));
        assert!(!board.mark_viewed("t"));
        board.apply(&hook("t", "turn-complete", ""), 4);
        assert!(board.apply(&hook("t", "interrupted", ""), 5));
        assert_eq!(board.get("t"), TerminalAgentState::default());
    }

    #[test]
    fn phone_and_desktop_share_receipts_across_restarts() {
        let base = tempfile::tempdir().unwrap();
        let companions = base.path().join("helpers/companion");
        let desktop = companions.join("desktop/inbox");
        let phone = HookInbox::new(&companions.join("phone"));
        fs::create_dir_all(&phone.dir).unwrap();
        fs::create_dir_all(&desktop).unwrap();
        HookInbox::new(desktop.parent().unwrap()).mark_receiving();
        fs::create_dir_all(base.path().join("workspaces")).unwrap();
        fs::write(
            base.path().join("workspaces/ws.json"),
            json!({
                "workspaceId": "ws", "name": "Workspace", "backend": {"remoteDirectory": "/w"},
                "terminals": [{"id": "t", "name": "Shell"}]
            })
            .to_string(),
        )
        .unwrap();

        let done = hook("t", "turn-complete", "first");
        crate::mailbox::deliver(&desktop, &done).unwrap();
        for _ in 0..12 {
            crate::mailbox::deliver(&desktop, &hook("t", "idle", "")).unwrap();
        }
        let restore = || AttentionBoard::restore(&phone, base.path());
        let mut board = restore();
        assert_eq!(
            board.get("t").attention.unwrap().message.as_deref(),
            Some("first")
        );
        assert_eq!(restore().get("t"), board.get("t"));
        assert!(board.mark_viewed("t"));
        assert!(restore().get("t").attention.is_none());
        let copies = HookInbox::new(desktop.parent().unwrap()).drain();
        assert!(copies.iter().any(|copy| copy.kind == "seen"
            && copy.hook_input["seen_delivery_id"] == done.delivery_id.as_deref().unwrap()));

        let next = hook("t", "turn-complete", "second");
        crate::mailbox::deliver(&desktop, &next).unwrap();
        assert!(restore().get("t").attention.is_some());
        for delivery in [&next, &done] {
            crate::mailbox::relay_seen(
                &desktop,
                "t",
                "claude-code",
                delivery.delivery_id.as_deref().unwrap(),
            );
        }
        assert!(restore().get("t").attention.is_none());
        assert!(restore().get("t").attention.is_none());
    }

    #[test]
    fn a_receipt_only_clears_its_delivery_even_when_it_arrives_first() {
        let mut board = AttentionBoard::default();
        let first = hook("t", "turn-complete", "first");
        let mut seen = hook("t", "seen", "");
        seen.hook_input = json!({"seen_delivery_id": first.delivery_id});
        assert!(!board.apply(&seen, 1));
        assert!(!board.apply(&first, 2));
        assert!(board.apply(&hook("t", "turn-complete", "next"), 3));
        assert!(!board.apply(&seen, 4));
        assert_eq!(board.get("t").attention.unwrap().updated_at, 3);
    }

    #[test]
    fn drains_copies_from_the_inbox_and_keeps_the_marker_fresh() {
        let dir = tempfile::tempdir().unwrap();
        let inbox = HookInbox::new(dir.path());
        fs::create_dir_all(dir.path().join("inbox")).unwrap();
        crate::mailbox::ingest_pending(
            &dir.path().join("inbox"),
            &hook("t", "turn-complete", "done"),
        )
        .unwrap();
        fs::write(dir.path().join("inbox").join("broken.json"), b"{").unwrap();

        let hooks = inbox.drain();
        inbox.mark_receiving();

        assert_eq!(hooks.len(), 1);
        assert_eq!(hooks[0].kind, "turn-complete");
        assert_eq!(fs::read_dir(dir.path().join("inbox")).unwrap().count(), 0);
        assert!(dir.path().join(RECEIVING_FILE).exists());
    }
}
