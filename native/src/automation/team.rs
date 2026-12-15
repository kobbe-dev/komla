//! Schema 2 uses an ID namespace rejected by the original CLI and its own
//! versioned cron line. Both schedulers still serialize branch allocation.
use super::*;
use crate::offline_workspace::{shell_quote, write_manifest, TerminalSession};
use std::collections::HashSet;
use std::fs;

pub(super) fn revision(a: &HostAutomation) -> anyhow::Result<u64> {
    a.extra
        .get("revision")
        .and_then(Value::as_u64)
        .context("Missing edit revision.")
}

pub(super) fn check_mutation<'a>(base: &Path, key: &'a str) -> anyhow::Result<&'a str> {
    if !key.starts_with("team.") {
        return Ok(key);
    }
    let (id, expected) = key
        .split_once(':')
        .context("Reload the automation before changing it.")?;
    let current = store::read(base, id).context("Automation no longer exists.")?;
    if revision(&current)? != expected.parse::<u64>()? {
        bail!("The automation changed. Reload before editing.")
    }
    Ok(id)
}

#[derive(Deserialize)]
pub(super) struct Row {
    id: String,
    name: String,
    #[serde(default)]
    prompt: String,
}

pub(super) fn rows(a: &HostAutomation) -> anyhow::Result<Vec<Row>> {
    if a.schema != 2 {
        bail!("Unsupported automation team schema.")
    }
    revision(a)?;
    let team = a.extra.get("team").context("Missing automation team.")?;
    let mut primary: Row = serde_json::from_value(team["primary"].clone())?;
    primary.prompt.clone_from(&a.prompt);
    let mut rows = vec![primary];
    rows.extend(serde_json::from_value::<Vec<Row>>(
        team["additional"].clone(),
    )?);
    if rows.len() > 256 {
        bail!("A workspace can adopt at most 256 agent tabs.");
    }
    let launches = templates(a)?;
    if rows.len() < 2 || launches.len() != rows.len() {
        bail!("Missing team launch commands.")
    }
    let (mut ids, mut names) = (HashSet::new(), HashSet::new());
    for (row, template) in rows.iter().zip(launches) {
        if row.id.trim().is_empty()
            || row.name.trim().is_empty()
            || row.name.chars().count() > 256
            || !ids.insert(&row.id)
            || !names.insert(row.name.trim().to_lowercase())
        {
            bail!("Each agent needs a unique ID and name.")
        }
        if row.prompt.trim().is_empty()
            || row.prompt.contains('\0')
            || !template.prompt_command.contains("{{prompt}}")
            || template.open_command.trim().is_empty()
        {
            bail!("{} needs a prompt and a compatible agent.", row.name)
        }
    }
    Ok(rows)
}

fn templates(a: &HostAutomation) -> anyhow::Result<Vec<ManifestLaunch>> {
    let mut launches = vec![a.launch.clone()];
    launches.extend(serde_json::from_value::<Vec<ManifestLaunch>>(
        a.extra
            .get("additionalLaunches")
            .context("Missing agent templates.")?
            .clone(),
    )?);
    Ok(launches)
}

pub(super) fn launch(
    base: &Path,
    automation: &HostAutomation,
    caller: &OfflineCaller,
    launcher: &mut dyn SessionLauncher,
    run: &mut AutomationRun,
) -> anyhow::Result<()> {
    let rows = rows(automation)?;
    let templates = templates(automation)?;
    run.agents = rows
        .iter()
        .map(|r| json!({"id":r.id,"name":r.name,"status":"unknown"}))
        .collect();
    {
        let _lock = Lock::store(base, STORE_LOCK_TIMEOUT)?;
        if store::read(base, &automation.id).as_ref() != Some(automation) {
            bail!("Automation changed before launch.")
        }
        store::record_run(base, run)?;
    }
    let at = run.scheduled_for.unwrap_or(run.started_at);
    let now = run.started_at;
    let mut group = Group {
        launcher,
        rows,
        templates,
        run,
    };
    let created = create_run_workspace(
        base,
        automation,
        group.run.trigger,
        at,
        caller,
        &mut group,
        now,
    )?;
    run.branch = created.branch;
    Ok(())
}

struct Group<'a> {
    launcher: &'a mut dyn SessionLauncher,
    rows: Vec<Row>,
    templates: Vec<ManifestLaunch>,
    run: &'a mut AutomationRun,
}

impl SessionLauncher for Group<'_> {
    fn new_terminal_id(&self) -> anyhow::Result<String> {
        self.launcher.new_terminal_id()
    }
    fn start(&mut self, session: &TerminalSession) -> anyhow::Result<()> {
        self.launcher.start(session)
    }
    fn stop(&mut self, id: &str) {
        self.launcher.stop(id)
    }
    fn publish_workspace(
        &mut self,
        base: &Path,
        id: &str,
        session: &TerminalSession,
        manifest: &Value,
    ) -> anyhow::Result<()> {
        let mut manifest = manifest.clone();
        let mut sessions = Vec::new();
        let mut terminals = Vec::new();
        for (i, (row, launch)) in self.rows.iter().zip(&self.templates).enumerate() {
            let mut next = session.clone();
            if i > 0 {
                next.terminal_id = self.new_terminal_id()?;
                for (key, value) in &mut next.environment {
                    if key == "KOMLA_TERMINAL_ID" {
                        value.clone_from(&next.terminal_id);
                    }
                }
            }
            next.command = launch
                .prompt_command
                .replace("{{prompt}}", &shell_quote(&row.prompt));
            terminals.push(
                json!({"id":next.terminal_id,"name":row.name,"layoutHint":"tab","createdAt":manifest["createdAt"]}),
            );
            self.run.agents[i]["terminalId"] = json!(next.terminal_id);
            sessions.push(next);
        }
        let journal = store::directory(base)
            .join("launches")
            .join(format!("{id}.json"));
        manifest["terminals"] = json!(terminals);
        manifest["pendingAutomation"] = json!(self.run.automation_id);
        store::write_atomically(&journal, &serde_json::to_vec(&manifest)?)?;
        manifest
            .as_object_mut()
            .unwrap()
            .remove("pendingAutomation");
        self.run.workspace_id = Some(id.to_owned());
        record(base, self.run).inspect_err(|_| {
            let _ = fs::remove_file(&journal);
        })?;
        // Never propagate an error to folder cleanup after this point.
        let mut started = Vec::new();
        for (i, next) in sessions.iter().enumerate() {
            match self.launcher.start(next) {
                Ok(()) => {
                    self.run.agents[i]["status"] = json!("launched");
                    started.push(terminals[i].clone());
                }
                Err(error) => {
                    self.run.agents[i]["status"] = json!("failed");
                    self.run.agents[i]["error"] =
                        json!(error.to_string().chars().take(512).collect::<String>());
                }
            }
            if let Err(error) = record(base, self.run) {
                eprintln!("Could not checkpoint launch: {error:#}");
            }
        }
        let count = started.len();
        self.run.status = if count == 0 {
            RunStatus::Failed
        } else if count == sessions.len() {
            RunStatus::Started
        } else {
            RunStatus::Partial
        };
        self.run.message = Some(format!("{count} of {} launched", sessions.len()));
        manifest["primaryTerminalId"] = started.first().map_or(Value::Null, |r| r["id"].clone());
        manifest["terminals"] = json!(started);
        let _ = store::write_atomically(&journal, &serde_json::to_vec(&manifest)?);
        if write_manifest(base, id, &manifest).is_ok() {
            let _ = fs::remove_file(journal);
        } else {
            self.run
                .message
                .as_mut()
                .unwrap()
                .push_str(". Workspace publication pending recovery.");
        }
        Ok(())
    }
}

// A reserved terminal ID does not imply a launch. Retain acknowledged tabs
// even if they have since exited. Probe only the gap between start and record.
fn reconcile_pending(base: &Path, id: &str, manifest: &mut Value) -> anyhow::Result<()> {
    let Some(automation) = manifest
        .as_object_mut()
        .and_then(|m| m.remove("pendingAutomation"))
    else {
        return Ok(());
    };
    let runs = store::runs(base, automation.as_str().context("Missing automation ID")?);
    let run = runs.iter().find(|r| r.workspace_id.as_deref() == Some(id));
    let terminals = manifest["terminals"]
        .as_array_mut()
        .context("Missing terminals")?;
    let mut started = Vec::new();
    for terminal in terminals.drain(..) {
        let tid = terminal["id"].as_str().context("Missing terminal ID")?;
        let status = run
            .and_then(|r| r.agents.iter().find(|a| a["terminalId"] == tid))
            .and_then(|a| a["status"].as_str());
        if status == Some("launched") || (status != Some("failed") && session_exists(tid)?) {
            started.push(terminal);
        }
    }
    manifest["primaryTerminalId"] = started.first().map_or(Value::Null, |r| r["id"].clone());
    manifest["terminals"] = json!(started);
    Ok(())
}

fn session_exists(id: &str) -> anyhow::Result<bool> {
    #[cfg(unix)]
    if crate::remote_pty::is_native(id) {
        return Ok(crate::remote_pty::exists(id));
    }
    let status = std::process::Command::new("tmux")
        .args([
            "-L",
            offline_workspace::TMUX_SOCKET_NAME,
            "has-session",
            "-t",
            &format!("=komla-{id}"),
        ])
        .env_remove("TMUX")
        .stderr(Stdio::null())
        .status()?;
    Ok(status.success())
}

/// Called under the tick lock. Never overwrite an adopted or edited workspace.
pub(super) fn recover(base: &Path) -> anyhow::Result<()> {
    let directory = store::directory(base).join("launches");
    if !directory.exists() {
        return Ok(());
    }
    for entry in fs::read_dir(directory)? {
        let path = entry?.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Some(id) = path
            .file_stem()
            .and_then(|s| s.to_str())
            .filter(|id| store::is_automation_id(id))
        else {
            continue;
        };
        // A broken journal must not stop unrelated schedules or hide the host listing.
        if let Err(error) = recover_workspace(base, id, &path) {
            eprintln!("Could not recover automation workspace {id}: {error:#}");
        }
    }
    Ok(())
}

fn recover_workspace(base: &Path, id: &str, path: &Path) -> anyhow::Result<()> {
    if !base.join("workspaces").join(format!("{id}.json")).exists() {
        let mut manifest: Value = serde_json::from_slice(&fs::read(path)?)?;
        if manifest["workspaceId"] != id {
            bail!("Mismatched workspace ID.");
        }
        reconcile_pending(base, id, &mut manifest)?;
        write_manifest(base, id, &manifest)?;
    }
    fs::remove_file(path)?;
    Ok(())
}
