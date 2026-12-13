#![cfg(unix)]
// Exercise the actual companion entry point, including its SSH stdio framing.
use std::io::{Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::Duration;

use serde_json::Value;

fn command(args: &[&str]) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_komla"));
    cmd.arg("__remote-pty").args(args);
    cmd
}
fn id() -> String {
    let mut bytes = [0; 16];
    getrandom::getrandom(&mut bytes).unwrap();
    format!("test-{:x}", u128::from_be_bytes(bytes))
}
struct Run {
    id: String,
    run: String,
}
impl Run {
    fn start(id: String, script: &str) -> Self {
        let out = command(&["start", &id, "sh", "-c", script])
            .output()
            .unwrap();
        assert!(out.status.success(), "{out:?}");
        let info: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(info["version"], 1);
        assert_eq!(info["id"], id);
        Self {
            id,
            run: info["run"].as_str().unwrap().to_owned(),
        }
    }
    fn stop(&self) -> bool {
        command(&["stop", &self.id, &self.run])
            .output()
            .unwrap()
            .status
            .success()
    }
    fn stream(&self) -> Child {
        command(&["stream", &self.id, &self.run])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap()
    }
}
impl Drop for Run {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}
struct Viewer {
    child: Child,
    frames: Receiver<Vec<u8>>,
    sequence: Option<u64>,
}
impl Viewer {
    fn attach(run: &Run) -> Self {
        Self::read_stream(run.stream(), 1024)
    }
    fn desktop(run: &Run) -> Self {
        let child = command(&["follow", &run.id, "current"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        Self::read_stream(child, 1)
    }
    fn read_stream(mut child: Child, capacity: usize) -> Self {
        let mut out = child.stdout.take().unwrap();
        let (tx, frames) = mpsc::sync_channel(capacity);
        std::thread::spawn(move || {
            let mut size = [0; 4];
            while out.read_exact(&mut size).is_ok() {
                let len = u32::from_be_bytes(size) as usize;
                assert!((9..=8 * 1024 * 1024).contains(&len));
                let mut frame = vec![0; len];
                if out.read_exact(&mut frame).is_err() || tx.send(frame).is_err() {
                    break;
                }
            }
        });
        Self {
            child,
            frames,
            sequence: None,
        }
    }
    fn send(&mut self, kind: u8, payload: &[u8]) {
        let input = self.child.stdin.as_mut().unwrap();
        input
            .write_all(&((payload.len() + 1) as u32).to_be_bytes())
            .unwrap();
        input.write_all(&[kind]).unwrap();
        input.write_all(payload).unwrap();
    }
    fn read(&mut self, kind: u8) -> Vec<u8> {
        let body = self
            .frames
            .recv_timeout(Duration::from_secs(8))
            .expect("waiting for PTY event");
        assert_eq!(body[0], kind);
        let seq = u64::from_be_bytes(body[1..9].try_into().unwrap());
        if let Some(last) = self.sequence {
            assert_eq!(seq, last + 1);
        }
        self.sequence = Some(seq);
        body[9..].to_vec()
    }
    fn recover(&mut self) -> Vec<u8> {
        loop {
            let frame = self.frames.recv_timeout(Duration::from_secs(8)).unwrap();
            let seq = u64::from_be_bytes(frame[1..9].try_into().unwrap());
            let last = self.sequence.replace(seq).unwrap();
            if frame[0] == 21 {
                assert!(seq > last + 1);
                return frame[13..].to_vec();
            }
            assert_eq!(frame[0], 18);
            assert_eq!(seq, last + 1);
        }
    }
    fn closed(&mut self) {
        assert!(matches!(
            self.frames.recv_timeout(Duration::from_secs(5)),
            Err(mpsc::RecvTimeoutError::Disconnected)
        ));
    }
}
impl Drop for Viewer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn rejects_duplicate_launch_and_stale_stop() {
    let first = Run::start(id(), "exec cat");
    assert!(!command(&["start", &first.id, "cat"])
        .output()
        .unwrap()
        .status
        .success());
    assert!(first.stop());
    let next = Run::start(first.id.clone(), "exec cat");
    assert_ne!(first.run, next.run);
    assert!(!first.stop());
    assert!(next.stop());
    assert!(!command(&["start", "../invalid", "cat"])
        .output()
        .unwrap()
        .status
        .success());
}

#[test]
fn raw_attach_stdin_eof_detaches_cleanly_and_allows_reattachment() {
    let run = Run::start(id(), "stty -echo; read line; echo received-$line; read end");
    let detached = command(&["attach", &run.id, &run.run]).output().unwrap();
    assert!(detached.status.success(), "{detached:?}");
    assert!(detached.stderr.is_empty());

    let mut viewer = Viewer::attach(&run);
    viewer.read(17);
    viewer.send(3, b"again\n");
    let mut output = Vec::new();
    while !output.windows(14).any(|s| s == b"received-again") {
        output.extend(viewer.read(18));
    }
}

#[test]
fn viewers_share_ordered_data_and_last_active_size() {
    let run = Run::start(
        id(),
        "stty -echo; echo ready; read a; printf '%s' \"$a\"; read b; exit 23",
    );
    let mut a = Viewer::attach(&run);
    if !a.read(17).windows(5).any(|s| s == b"ready") {
        a.read(18);
    }
    let mut b = Viewer::attach(&run);
    assert!(b.read(17).windows(5).any(|s| s == b"ready"));
    let size = [0, 100, 0, 30];
    b.send(4, &size);
    assert_eq!(a.read(19), size);
    assert_eq!(b.read(19), size);
    a.send(3, b"hello\n");
    for viewer in [&mut a, &mut b] {
        assert_eq!(viewer.read(19), [0, 80, 0, 24]);
        assert_eq!(viewer.read(18), b"hello");
    }
    b.send(5, &[]);
    b.closed();
    a.send(3, b"exit\n");
    assert_eq!(a.read(20), 23i32.to_be_bytes());
    a.closed();
}

#[test]
fn oversized_input_closes_only_its_viewer() {
    let run = Run::start(id(), "exec cat");
    let mut bad = Viewer::attach(&run);
    bad.read(17);
    bad.child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(&u32::MAX.to_be_bytes())
        .unwrap();
    bad.closed();
    let mut good = Viewer::attach(&run);
    good.read(17);
    assert!(run.stop());
    assert_eq!(good.read(20).len(), 4);
}

#[test]
fn advertises_kitty_and_streams_live_graphics_without_replaying_uploads() {
    let run = Run::start(
        id(),
        r#"read go; printf '%s %s\033_Ga=q,i=1;AAAA\033\\done' "$TERM" "$TERM_PROGRAM"; exec cat"#,
    );
    let mut viewer = Viewer::attach(&run);
    viewer.read(17);
    viewer.send(3, b"\n");
    let mut output = Vec::new();
    while !output.ends_with(b"done") {
        output.extend(viewer.read(18));
    }
    assert!(output.ends_with(b"xterm-256color Komla-kitty\x1b_Ga=q,i=1;AAAA\x1b\\done"));
    let snapshot = Viewer::attach(&run).read(17);
    assert!(!snapshot.windows(4).any(|s| s == b"AAAA"));
}

#[test]
fn answers_queries_before_a_viewer_arrives() {
    // The program cannot reach the prompt without a reply from its owner.
    let run = Run::start(
        id(),
        r#"stty raw -echo; printf 'abc\033[6n'; reply=$(dd bs=1 count=6 2>/dev/null); test "$reply" = "$(printf '\033[1;4R')" && printf success; exec cat"#,
    );
    let mut viewer = Viewer::attach(&run);
    let mut bytes = viewer.read(17);
    while !bytes.windows(7).any(|s| s == b"success") {
        bytes.extend(viewer.read(18));
    }
}

#[test]
fn stalled_viewer_does_not_block_another_viewer() {
    let run = Run::start(
        id(),
        "read go; dd if=/dev/zero bs=16384 count=256 2>/dev/null; echo finished; exec cat",
    );
    let mut stalled = run.stream();
    // Read the snapshot header, then stop draining this viewer's pipe.
    let mut header = [0; 5];
    stalled
        .stdout
        .as_mut()
        .unwrap()
        .read_exact(&mut header)
        .unwrap();
    assert_eq!(header[4], 17);
    let mut fast = Viewer::attach(&run);
    fast.read(17);
    fast.send(3, b"go\n");
    let mut bytes = Vec::new();
    loop {
        bytes.extend(fast.read(18));
        if bytes.windows(8).any(|s| s == b"finished") {
            break;
        }
        let keep = bytes.len().saturating_sub(7);
        bytes.drain(..keep);
    }
    let _ = stalled.kill();
    stalled.wait().unwrap();
    assert!(run.stop());
}

#[test]
fn explicit_stop_ends_jobs_that_ignore_hangup() {
    let temp = tempfile::tempdir().unwrap();
    let marker = temp.path().join("survived");
    let path = marker.to_str().unwrap().replace('\'', "'\"'\"'");
    let run = Run::start(
        id(),
        &format!("trap '' HUP; (sleep 1; echo alive > '{path}') & echo started; wait"),
    );
    let mut viewer = Viewer::attach(&run);
    let mut bytes = viewer.read(17);
    while !bytes.windows(7).any(|s| s == b"started") {
        bytes.extend(viewer.read(18));
    }
    assert!(run.stop());
    std::thread::sleep(Duration::from_millis(1200));
    assert!(!marker.exists());
}

#[test]
fn ensure_reuses_the_owner_and_follow_checks_the_run() {
    let run = Run::start(id(), "exec cat");
    let out = command(&["ensure", &run.id, "false"]).output().unwrap();
    assert!(out.status.success());
    let info: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(info["run"], run.run);
    for action in ["follow", "stop", "stream"] {
        let key = if action == "follow" {
            "wrong"
        } else {
            "current"
        };
        assert!(!command(&[action, &run.id, key])
            .output()
            .unwrap()
            .status
            .success());
    }
    assert!(run.stop());
}

#[test]
fn slow_desktop_resynchronizes_then_accepts_input() {
    let run = Run::start(
        id(),
        "stty -echo; printf '\\033]7501;state=working\\007'; read go; dd if=/dev/zero bs=16384 count=256 2>/dev/null; printf '\\033]7501;state=clear\\007'; echo finished; read input; echo live-$input; exit 23",
    );
    let mut slow = Viewer::desktop(&run);
    slow.read(17);
    // Keep the first viewer stalled until an independent viewer sees the end.
    let mut fast = Viewer::attach(&run);
    fast.read(17);
    fast.send(3, b"go\n");
    let mut tail = Vec::new();
    while !tail.windows(8).any(|s| s == b"finished") {
        let keep = tail.len().saturating_sub(7);
        tail.drain(..keep);
        tail.extend(fast.read(18));
    }
    let snapshot = slow.recover();
    assert!(snapshot.starts_with(b"\x1b]7501;state=clear"));
    assert!(snapshot.windows(8).any(|s| s == b"finished"));
    slow.send(3, b"ok\n");
    let mut text = vec![];
    while !text.windows(7).any(|s| s == b"live-ok") {
        text.extend(slow.read(18));
    }
    assert_eq!(slow.read(20), 23i32.to_be_bytes());
}

#[test]
fn exit_reaches_a_paused_desktop_after_a_burst() {
    let run = Run::start(
        id(),
        "read go; dd if=/dev/zero bs=16384 count=256 2>/dev/null; printf '\\033]7501;state=done\\007'; echo finished; exit 23",
    );
    let mut slow = Viewer::desktop(&run);
    slow.read(17);
    let mut fast = Viewer::attach(&run);
    fast.read(17);
    fast.send(3, b"go\n");
    loop {
        let frame = fast.frames.recv_timeout(Duration::from_secs(8)).unwrap();
        if frame[0] == 20 {
            break;
        }
    }
    std::thread::sleep(Duration::from_millis(300));
    let snapshot = slow.recover();
    assert!(snapshot.starts_with(b"\x1b]7501;state=done"));
    assert!(snapshot.windows(8).any(|s| s == b"finished"));
    assert_eq!(slow.read(20), 23i32.to_be_bytes());
}

#[test]
fn read_only_search_finds_primary_history_and_active_text() {
    let run = Run::start(
        id(),
        r#"printf 'Find before\n'; i=0; while [ $i -lt 50 ]; do echo line; i=$((i+1)); done; printf '\033[?1049h\033[HFind after'; exec cat"#,
    );
    let mut viewer = Viewer::attach(&run);
    let mut bytes = viewer.read(17);
    while !bytes.windows(10).any(|s| s == b"Find after") {
        bytes.extend(viewer.read(18));
    }
    let mut search = command(&["search", &run.id])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    search.stdin.take().unwrap().write_all(b"find").unwrap();
    let out = search.wait_with_output().unwrap();
    assert!(out.status.success());
    assert_eq!(
        serde_json::from_slice::<Value>(&out.stdout).unwrap(),
        serde_json::json!(["Find before", "Find after"])
    );
    viewer.send(3, b"still here\n");
    assert!(viewer.read(18).windows(10).any(|s| s == b"still here"));
}

#[test]
fn desktop_input_reclaims_the_route_and_forwarded_agent_together() {
    let dir = tempfile::tempdir_in("/tmp").unwrap();
    let id = format!("npty_{}", &id()[5..17]);
    let first_agent = dir.path().join("first");
    let _listener = std::os::unix::net::UnixListener::bind(&first_agent).unwrap();
    let link = std::path::PathBuf::from(format!(
        "/tmp/komla-pty-{}/{}.agent",
        unsafe { libc::geteuid() },
        id
    ));
    let out = command(&[
        "start",
        &id,
        "sh",
        "-c",
        "readlink \"$SSH_AUTH_SOCK\" > \"$1\"; exec cat",
        "sh",
        dir.path().join("startup").to_str().unwrap(),
    ])
    .env("KOMLA_FORWARD_AGENT", "1")
    .env("SSH_AUTH_SOCK", "/initial")
    .output()
    .unwrap();
    assert!(out.status.success(), "{out:?}");
    let info: Value = serde_json::from_slice(&out.stdout).unwrap();
    let run = Run {
        id,
        run: info["run"].as_str().unwrap().to_owned(),
    };
    assert!(!dir.path().join("startup").exists());
    let attach = |port: &str, agent: &str| {
        let child = command(&["follow", &run.id, "current"])
            .env("KOMLA_VIEWER_PORT", port)
            .env("KOMLA_VIEWER_INSTALLATION", format!("desktop-{port}"))
            .env("KOMLA_VIEWER_INBOX", format!("/inbox/{port}"))
            .env("SSH_AUTH_SOCK", agent)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut viewer = Viewer::read_stream(child, 32);
        viewer.read(17);
        viewer
    };
    let check = |port: u16, agent: Option<&str>| {
        let out = command(&["inspect", &run.id]).output().unwrap();
        let info: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(info["installation"], format!("desktop-{port}"));
        assert_eq!(info["route"]["port"], port);
        assert_eq!(info["route"]["inbox"], format!("/inbox/{port}"));
        assert_eq!(
            std::fs::read_link(&link).ok().as_deref(),
            agent.map(std::path::Path::new)
        );
    };
    let _first = attach("61001", first_agent.to_str().unwrap());
    for _ in 0..100 {
        if std::fs::read_to_string(dir.path().join("startup")).is_ok_and(|s| !s.is_empty()) {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(
        std::fs::read_to_string(dir.path().join("startup"))
            .unwrap()
            .trim(),
        first_agent.to_str().unwrap()
    );
    check(61001, first_agent.to_str());
    let mut same_link = attach("61001", link.to_str().unwrap());
    check(61001, first_agent.to_str());
    let _second = attach("61002", "/second");
    check(61002, Some("/second"));
    same_link.send(3, b"hello\n");
    same_link.read(18);
    check(61001, first_agent.to_str());
    let _third = attach("61003", "");
    check(61003, None);
}

#[test]
fn desktop_gets_the_exit_status_of_a_command_that_finished_before_follow() {
    let id = id();
    let out = command(&["start", &id, "sh", "-c", "echo finished"])
        .env("KOMLA_WAIT_FOR_VIEWER", "1")
        .output()
        .unwrap();
    assert!(out.status.success());
    let info: Value = serde_json::from_slice(&out.stdout).unwrap();
    let run = Run {
        id,
        run: info["run"].as_str().unwrap().to_owned(),
    };
    std::thread::sleep(Duration::from_millis(300));
    let mut viewer = Viewer::desktop(&run);
    assert!(String::from_utf8_lossy(&viewer.read(17)).contains("finished"));
    assert_eq!(viewer.read(20), 0i32.to_be_bytes());
}
