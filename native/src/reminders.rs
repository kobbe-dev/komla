//! The PTY owner is the sole scheduler. A desktop disconnect never destroys it.
//! A private Unix socket serves both detached CLI calls and connected desktops.
use crate::{
    automation::{
        schedule::{next_interval, next_occurrence, DURATION_RANGE},
        AutomationSchedule,
    },
    clock::now_ms,
    pty_proxy::{foreground_group, ProgramReport},
    remote_pty::registry,
};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    io::Read,
    os::unix::net::{UnixListener, UnixStream},
    path::PathBuf,
    sync::mpsc,
    time::{Duration, Instant},
};

fn path(id: &str) -> Result<PathBuf> {
    Ok(registry::path(id)?.with_extension("reminders"))
}
pub fn call(id: &str, input: &Value) -> Result<Value> {
    let mut s = UnixStream::connect(path(id)?).context(
        "No schedule service for this pane. Start a new terminal with the updated companion.",
    )?;
    ensure!(registry::same_user(&s), "invalid terminal owner");
    s.set_read_timeout(Some(Duration::from_secs(5)))?;
    s.set_write_timeout(Some(Duration::from_secs(5)))?;
    serde_json::to_writer(&mut s, input)?;
    s.shutdown(std::net::Shutdown::Write)?;
    let out: Value = serde_json::from_reader(s.take(8 * 1024 * 1024))?;
    if let Some(error) = out["error"].as_str() {
        anyhow::bail!("{error}");
    }
    Ok(out)
}
pub fn desktop(id: &str) -> Result<()> {
    let input: Value = serde_json::from_reader(std::io::stdin().take(262144))?;
    println!("{}", call(id, &input)?);
    Ok(())
}
type Command = (Value, mpsc::Sender<Value>);
fn serve(mut s: UnixStream, tx: &mpsc::SyncSender<Command>) -> Result<()> {
    ensure!(registry::same_user(&s), "invalid caller");
    s.set_read_timeout(Some(Duration::from_secs(2)))?;
    s.set_write_timeout(Some(Duration::from_secs(2)))?;
    let request = serde_json::from_reader((&mut s).take(262144))?;
    let (reply, result) = mpsc::channel();
    tx.try_send((request, reply))
        .map_err(|_| anyhow::anyhow!("terminal busy"))?;
    serde_json::to_writer(s, &result.recv_timeout(Duration::from_secs(4))?)?;
    Ok(())
}

struct Entry {
    data: Value,
    group: i32,
    thread: Option<String>,
    manual: bool,
    shell: bool,
}
fn time(v: &Value, key: &str) -> Option<u64> {
    v[key].as_u64()
}
fn calendar(v: &Value, after: u64) -> Result<u64> {
    let schedule: AutomationSchedule = serde_json::from_value(v["calendar"].clone())?;
    ensure!(
        !schedule.cron.trim_start().starts_with('@')
            && schedule.cron.len() <= 200
            && schedule.time_zone.len() <= 100,
        "invalid calendar"
    );
    Ok(next_occurrence(&schedule, after.try_into()?)?
        .context("no future run")?
        .try_into()?)
}
fn create(mut data: Value, now: u64) -> Result<Value> {
    let text = data["text"].as_str().context("missing prompt")?.trim();
    ensure!(
        !text.is_empty()
            && text.encode_utf16().count() <= 32000
            && !text.chars().any(|c| c.is_control() && c != '\n'),
        "invalid terminal text"
    );
    data["text"] = text.to_owned().into();
    ensure!(
        ["at", "delayMs", "intervalMs", "calendar"]
            .iter()
            .filter(|k| !data[**k].is_null())
            .count()
            == 1,
        "choose exactly one schedule"
    );
    for k in ["delayMs", "intervalMs", "graceMs"] {
        ensure!(
            data[k].is_null() || DURATION_RANGE.contains(&time(&data, k).unwrap_or(0)),
            "invalid duration"
        );
    }
    for k in ["startAt", "at", "endAt"] {
        ensure!(
            data[k].is_null() || (1..=8640000000000000).contains(&time(&data, k).unwrap_or(0)),
            "invalid date"
        );
    }
    ensure!(
        data["limit"].is_null() || (1..=1000000).contains(&time(&data, "limit").unwrap_or(0)),
        "invalid run limit"
    );
    let start = now.max(time(&data, "startAt").unwrap_or(0));
    let due = if !data["calendar"].is_null() {
        calendar(&data, start)?
    } else {
        time(&data, "at").unwrap_or_else(|| {
            start
                + time(&data, "delayMs")
                    .or_else(|| time(&data, "intervalMs"))
                    .unwrap_or(0)
        })
    };
    ensure!(
        due > now && due <= time(&data, "endAt").unwrap_or(u64::MAX),
        "choose a future run within the schedule dates"
    );
    let mut random = [0u8; 16];
    getrandom::getrandom(&mut random)?;
    random[6] = random[6] & 15 | 64;
    random[8] = random[8] & 63 | 128;
    let id = format!("{:032x}", u128::from_be_bytes(random));
    if data["action"] == "create" {
        data["id"] = format!(
            "{}-{}-{}-{}-{}",
            &id[..8],
            &id[8..12],
            &id[12..16],
            &id[16..20],
            &id[20..]
        )
        .into();
    }
    data.as_object_mut()
        .context("invalid schedule")?
        .remove("action");
    data["revision"] = 1.into();
    data["runs"] = 0.into();
    data["history"] = json!([]);
    data["paused"] = false.into();
    set_due(&mut data, due);
    Ok(data)
}
fn set_due(data: &mut Value, due: u64) {
    data["dueAt"] = due.into();
    data["expiresAt"] = (due + time(data, "graceMs").unwrap_or(3600000)).into();
}
fn repeating(d: &Value) -> bool {
    !d["calendar"].is_null() || !d["intervalMs"].is_null()
}
fn finish(
    history: &mut Vec<(Option<String>, Value)>,
    entry: &mut Entry,
    now: u64,
    status: &str,
) -> bool {
    let keep = advance(entry, now, status);
    if !keep {
        history.insert(
            0,
            (
                entry.thread.clone(),
                json!({"id":entry.data["id"],"at":now,"status":status}),
            ),
        );
        history.truncate(10);
    }
    keep
}
fn advance(entry: &mut Entry, now: u64, status: &str) -> bool {
    let d = &mut entry.data;
    if let Some(h) = d["history"].as_array_mut() {
        h.insert(0, json!({"at":now,"status":status}));
        h.truncate(10);
    }
    let manual = std::mem::take(&mut entry.manual);
    if status == "unknown" || status == "blocked" {
        d["paused"] = true.into();
        return true;
    }
    if status == "sent" {
        d["runs"] = (time(d, "runs").unwrap_or(0) + 1).into();
    }
    if !repeating(d) || time(d, "runs") >= Some(time(d, "limit").unwrap_or(u64::MAX)) {
        return false;
    }
    let due = time(d, "dueAt").unwrap_or(now);
    if manual && due > now {
        return true;
    }
    let next = if let Some(step) = time(d, "intervalMs") {
        next_interval(due as i64, step as i64, now as i64) as u64
    } else if let Ok(next) = calendar(d, now) {
        next
    } else {
        return false;
    };
    set_due(d, next);
    next <= time(d, "endAt").unwrap_or(u64::MAX)
}

#[derive(Default)]
pub struct Scheduler {
    channel: Option<(PathBuf, mpsc::Receiver<Command>)>,
    entries: Vec<Entry>,
    completed: Vec<(Option<String>, Value)>,
    program: Option<i32>,
    ready: bool,
    thread: Option<String>,
    enter: Option<(String, Instant)>,
    bracketed: bool,
    tail: Vec<u8>,
}
impl Drop for Scheduler {
    fn drop(&mut self) {
        if let Some((path, _)) = &self.channel {
            let _ = std::fs::remove_file(path);
        }
    }
}
impl Scheduler {
    pub fn open(id: &str) -> Self {
        let mut state = Self::default();
        if let Ok(path) = path(id) {
            if UnixStream::connect(&path).is_ok() {
                return state;
            }
            let _ = std::fs::remove_file(&path);
            if let Ok(listener) = UnixListener::bind(&path) {
                let (tx, rx) = mpsc::sync_channel(4);
                if std::thread::Builder::new()
                    .name("pane-schedules".into())
                    .spawn(move || {
                        for stream in listener.incoming().flatten() {
                            let _ = serve(stream, &tx);
                        }
                    })
                    .is_ok()
                {
                    state.channel = Some((path, rx));
                }
            }
        }
        state
    }
    pub fn output(&mut self, bytes: &[u8]) {
        self.tail.extend_from_slice(bytes);
        for w in self.tail.windows(8) {
            if w == b"\x1b[?2004h" {
                self.bracketed = true;
            } else if w == b"\x1b[?2004l" {
                self.bracketed = false;
            }
        }
        self.tail.drain(..self.tail.len().saturating_sub(7));
    }
    pub fn report(&mut self, fd: i32, report: &ProgramReport) {
        if matches!(report, ProgramReport::Clear) {
            self.thread = None;
            self.program = None;
            self.entries.retain(|e| e.shell);
            self.ready = false;
            return;
        }
        self.program = foreground_group(fd);
        self.ready = matches!(report,ProgramReport::Reporting(bytes) if !bytes.windows(11).any(|v|v==b"state=error"));
    }
    fn apply(&mut self, input: &Value, group: Option<i32>, free: bool, now: u64) -> Result<Value> {
        if let Some(thread) = input["promptThread"].as_str() {
            self.entries
                .retain(|e| e.thread.as_deref().is_none_or(|t| t == thread));
            self.thread = Some(thread.to_string());
            return Ok(json!({}));
        }
        let thread = input["thread"].as_str();
        let shell = input["shell"] == true;
        if let Some(t) = thread {
            let policy = std::env::var("KOMLA_REMINDER_POLICY").unwrap_or_default();
            ensure!(
                policy != "off" && (policy != "once" || !repeating(&input["request"])),
                "terminal scheduling disabled by Agent access"
            );
            ensure!(
                !shell && !t.is_empty() && self.thread.as_deref() == Some(t),
                "cannot verify calling Codex thread"
            );
        }
        let request = &input["request"];
        let action = request["action"].as_str().context("missing action")?;
        let own = |e: &Entry| thread.is_none() || !e.shell && e.thread.as_deref() == thread;
        if action == "list" {
            let mut out = json!({"reminders":self.entries.iter().filter(|e|own(e)).map(|e|&e.data).collect::<Vec<_>>()});
            let completed: Vec<_> = self
                .completed
                .iter()
                .filter(|(t, _)| thread.is_none() || t.as_deref() == thread)
                .map(|(_, v)| v)
                .collect();
            if !completed.is_empty() {
                out["completed"] = json!(completed);
            }
            return Ok(out);
        }
        if self
            .enter
            .as_ref()
            .is_some_and(|(id, _)| request["id"] == *id)
        {
            anyhow::bail!("input delivery is in progress");
        }
        let index = if action == "create" {
            None
        } else {
            Some(
                self.entries
                    .iter()
                    .position(|e| own(e) && e.data["id"] == request["id"])
                    .context("no such reminder")?,
            )
        };
        if let Some(i) = index {
            ensure!(
                request["revision"].is_null()
                    || request["revision"] == self.entries[i].data["revision"],
                "Schedule changed. Reopen it before editing."
            );
        }
        if matches!(action, "create" | "edit") {
            ensure!(
                self.entries.len() < 32 || index.is_some(),
                "too many reminders"
            );
            let group = group.context("no foreground program")?;
            ensure!(
                if shell {
                    self.program.is_none()
                } else {
                    self.program == Some(group)
                },
                "select a reporting agent or explicitly enable shell commands"
            );
            let mut data = create(request.clone(), now)?;
            data["shell"] = shell.into();
            if let Some(i) = index {
                data["revision"] =
                    (time(&self.entries[i].data, "revision").unwrap_or(0) + 1).into();
                data["history"] = self.entries[i].data["history"].clone();
                data["runs"] = self.entries[i].data["runs"].clone();
            }
            let entry = Entry {
                data: data.clone(),
                group,
                thread: self.thread.clone(),
                manual: false,
                shell,
            };
            if let Some(i) = index {
                self.entries[i] = entry;
            } else {
                self.entries.push(entry);
            }
            return Ok(json!({"reminders":[data]}));
        }
        let i = index.context("missing reminder")?;
        let e = &mut self.entries[i];
        match action {
            "delete" => {
                self.entries.remove(i);
                return Ok(json!({"reminders":[]}));
            }
            "pause" | "resume" => {
                e.data["revision"] = (time(&e.data, "revision").unwrap_or(0) + 1).into();
                e.data["paused"] = (action == "pause").into();
                if action == "resume"
                    && repeating(&e.data)
                    && time(&e.data, "dueAt").is_some_and(|due| due <= now)
                    && !finish(&mut self.completed, e, now, "missed")
                {
                    self.entries.remove(i);
                    return Ok(json!({"reminders":[]}));
                }
            }
            "run" => {
                ensure!(
                    free && self.enter.is_none()
                        && group == Some(e.group)
                        && (e.shell && self.program.is_none()
                            || !e.shell && self.ready && self.program == group),
                    "terminal is busy"
                );
                e.manual = true;
            }
            _ => anyhow::bail!("unknown schedule action"),
        }
        Ok(json!({"reminders":[e.data]}))
    }
    pub fn tick(&mut self, fd: i32, free: bool) {
        let now = now_ms();
        if let Some(Ok((cmd, reply))) = self.channel.as_ref().map(|(_, rx)| rx.try_recv()) {
            let response = self
                .apply(&cmd, foreground_group(fd), free, now)
                .unwrap_or_else(|err| json!({"error":err.to_string()}));
            let _ = reply.send(response);
        }
        if self.entries.is_empty() {
            self.enter = None;
            return;
        }
        let group = foreground_group(fd);
        // Give an accepted Run now the next write, ahead of scheduled entries.
        let mut used = self.entries.iter().any(|e| e.manual);
        if let Some((id, when)) = &self.enter {
            if when.elapsed() < Duration::from_millis(150) {
                return;
            }
            let id = id.clone();
            self.enter = None;
            self.entries.retain_mut(|e| {
                if e.data["id"] != id {
                    return true;
                }
                let sent = free
                    && group == Some(e.group)
                    && (e.shell && self.program.is_none()
                        || !e.shell && self.ready && self.program == group)
                    && (e.manual || e.data["paused"] != true)
                    && write_once(fd, b"\r");
                finish(
                    &mut self.completed,
                    e,
                    now,
                    if sent { "sent" } else { "unknown" },
                )
            });
            return;
        }
        self.entries.retain_mut(|e| {
            let d = &e.data;
            if now > time(d, "endAt").unwrap_or(u64::MAX)
                || !crate::pty_proxy::group_exists(e.group)
            {
                return false;
            }
            if !repeating(d) && now >= time(d, "expiresAt").unwrap_or(0) {
                return finish(&mut self.completed, e, now, "expired");
            }
            if !e.manual && (d["paused"] == true || now < time(d, "dueAt").unwrap_or(0)) {
                return true;
            }
            if !e.manual
                && repeating(d)
                && (now >= time(d, "expiresAt").unwrap_or(0)
                    || (d["skipBusy"] != false && now - time(d, "dueAt").unwrap_or(0) >= 60000))
            {
                return finish(&mut self.completed, e, now, "missed");
            }
            if (used && !e.manual)
                || !free
                || group != Some(e.group)
                || if e.shell {
                    self.program.is_some()
                } else {
                    !self.ready || self.program != group
                }
            {
                if e.manual {
                    e.manual = false;
                } else if repeating(d) && d["skipBusy"] != false {
                    return finish(&mut self.completed, e, now, "skipped");
                }
                return true;
            }
            let text = d["text"].as_str().unwrap_or_default();
            if !self.bracketed && text.contains('\n') {
                return finish(&mut self.completed, e, now, "blocked");
            }
            let paste = if self.bracketed {
                format!("\x1b[200~{text}\x1b[201~")
            } else {
                text.to_owned()
            };
            used = true;
            if !write_once(fd, paste.as_bytes()) {
                return finish(&mut self.completed, e, now, "unknown");
            }
            if d["pressEnter"] == false {
                return finish(&mut self.completed, e, now, "sent");
            }
            self.enter = Some((
                d["id"].as_str().unwrap_or_default().to_string(),
                Instant::now(),
            ));
            true
        });
    }
}
fn write_once(fd: i32, data: &[u8]) -> bool {
    // A partial write is ambiguous. Never replay it or append Enter.
    unsafe { libc::write(fd, data.as_ptr().cast(), data.len()) == data.len() as isize }
}
