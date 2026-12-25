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
    pty_dir: Option<std::path::PathBuf>,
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
            pty_dir: None,
        }
    }
    fn stop(&self) -> bool {
        let mut cmd = command(&["stop", &self.id, &self.run]);
        if let Some(dir) = &self.pty_dir {
            cmd.env("KOMLA_PTY_DIR", dir);
        }
        cmd.output().unwrap().status.success()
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
            .recv_timeout(Duration::from_secs(30))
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
            let frame = self.frames.recv_timeout(Duration::from_secs(30)).unwrap();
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
            self.frames.recv_timeout(Duration::from_secs(30)),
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
        // No line end: the terminal can deliver one on its own, after the text.
        "stty -echo; printf ready; read a; printf '%s' \"$a\"; read b; exit 23",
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
    // Up to the line end, which the terminal can deliver on its own, after the text.
    while !text.windows(9).any(|s| s == b"live-ok\r\n") {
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
        let frame = fast.frames.recv_timeout(Duration::from_secs(30)).unwrap();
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
    let mut echoed = Vec::new();
    while !echoed.windows(10).any(|s| s == b"still here") {
        echoed.extend(viewer.read(18));
    }
}

#[test]
fn desktop_input_reclaims_the_route_and_forwarded_agent_together() {
    let dir = tempfile::tempdir_in("/tmp").unwrap();
    let pty_dir = dir.path().join("pty");
    let id = format!("npty_{}", &id()[5..17]);
    let first_agent = dir.path().join("first");
    let _listener = std::os::unix::net::UnixListener::bind(&first_agent).unwrap();
    let link = pty_dir.join(format!("{id}.agent"));
    let shared_link = pty_dir.join("ssh-agent");
    let out = command(&[
        "start",
        &id,
        "sh",
        "-c",
        "readlink \"$SSH_AUTH_SOCK\" > \"$1\"; exec cat",
        "sh",
        dir.path().join("startup").to_str().unwrap(),
    ])
    .env("KOMLA_PTY_DIR", &pty_dir)
    .env("KOMLA_FORWARD_AGENT", "1")
    .env("SSH_AUTH_SOCK", "/initial")
    .output()
    .unwrap();
    assert!(out.status.success(), "{out:?}");
    let info: Value = serde_json::from_slice(&out.stdout).unwrap();
    let run = Run {
        id,
        run: info["run"].as_str().unwrap().to_owned(),
        pty_dir: Some(pty_dir.clone()),
    };
    assert!(!dir.path().join("startup").exists());
    let connect_viewer = |port: &str, agent: &str, background: bool| {
        let child = command(&["follow", &run.id, "current"])
            .env("KOMLA_PTY_DIR", &pty_dir)
            .env(
                "KOMLA_BACKGROUND_VIEWER",
                if background { "1" } else { "0" },
            )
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
        let out = command(&["inspect", &run.id])
            .env("KOMLA_PTY_DIR", &pty_dir)
            .output()
            .unwrap();
        let info: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(info["installation"], format!("desktop-{port}"));
        assert_eq!(info["route"]["port"], port);
        assert_eq!(info["route"]["inbox"], format!("/inbox/{port}"));
        assert_eq!(
            std::fs::read_link(&link).ok().as_deref(),
            agent.map(std::path::Path::new)
        );
        assert_eq!(
            std::fs::read_link(&shared_link).ok().as_deref(),
            agent.map(std::path::Path::new)
        );
    };
    let attach = |port: &str, agent: &str| connect_viewer(port, agent, false);
    let _first = attach("61001", first_agent.to_str().unwrap());
    for _ in 0..1000 {
        if std::fs::read_to_string(dir.path().join("startup")).is_ok_and(|s| s.ends_with('\n')) {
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
    let mut same_link = attach("61001", shared_link.to_str().unwrap());
    check(61001, first_agent.to_str());
    let _second = attach("61002", "/second");
    check(61002, Some("/second"));
    same_link.send(3, b"hello\n");
    same_link.read(18);
    check(61001, first_agent.to_str());
    let _third = attach("61003", "");
    check(61003, None);
    let mut warm = connect_viewer("61004", "/fourth", true);
    check(61003, None);
    let size = [0, 100, 0, 30];
    warm.send(4, &size);
    // The active desktop still gets output at its original size.
    let mut active = _third;
    active.send(3, b"x");
    warm.read(18);
    warm.send(3, b"hello\n");
    assert_eq!(warm.read(19), size);
    check(61004, Some("/fourth"));
}

#[test]
fn deferred_offline_terminal_starts_immediately_and_picks_up_desktop_agent() {
    let dir = tempfile::tempdir_in("/tmp").unwrap();
    let pty_dir = dir.path().join("pty");
    let id = format!("npty_{}", &id()[5..17]);
    let agent_sock = dir.path().join("desktop-agent");
    let _listener = std::os::unix::net::UnixListener::bind(&agent_sock).unwrap();
    let shared_link = pty_dir.join("ssh-agent");
    let env_file = dir.path().join("env-sock");
    let out = command(&[
        "start",
        &id,
        "sh",
        "-c",
        "printf '%s\\n' \"$SSH_AUTH_SOCK\" > \"$1\"; exec cat",
        "sh",
        env_file.to_str().unwrap(),
    ])
    .env("KOMLA_PTY_DIR", &pty_dir)
    .env("KOMLA_FORWARD_AGENT", "deferred")
    .env_remove("SSH_AUTH_SOCK")
    .output()
    .unwrap();
    assert!(out.status.success(), "{out:?}");
    let info: Value = serde_json::from_slice(&out.stdout).unwrap();
    let run = Run {
        id,
        run: info["run"].as_str().unwrap().to_owned(),
        pty_dir: Some(pty_dir.clone()),
    };
    // Must start immediately without waiting for a viewer to attach.
    for _ in 0..1000 {
        if std::fs::read_to_string(&env_file).is_ok_and(|s| s.ends_with('\n')) {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let expected_shared = std::fs::canonicalize(&pty_dir).unwrap().join("ssh-agent");
    assert_eq!(
        std::fs::read_to_string(&env_file).unwrap().trim_end(),
        expected_shared.to_str().unwrap()
    );
    assert!(!shared_link.is_symlink());

    // Once Desktop attaches with a forwarded agent, the shared link points at it.
    let child = command(&["follow", &run.id, "current"])
        .env("KOMLA_PTY_DIR", &pty_dir)
        .env("KOMLA_VIEWER_PORT", "61011")
        .env("KOMLA_VIEWER_INSTALLATION", "desktop-61011")
        .env("KOMLA_VIEWER_INBOX", "/inbox/61011")
        .env("SSH_AUTH_SOCK", agent_sock.to_str().unwrap())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut viewer = Viewer::read_stream(child, 32);
    viewer.read(17);
    assert_eq!(
        std::fs::read_link(&shared_link).ok().as_deref(),
        Some(agent_sock.as_path())
    );
}

#[test]
fn shared_agent_link_fails_over_when_a_terminal_exits_or_disconnects() {
    let dir = tempfile::tempdir_in("/tmp").unwrap();
    let pty_dir = dir.path().join("pty");
    let id1 = format!("npty_{}", &id()[5..17]);
    let id2 = format!("npty_{}", &id()[5..17]);
    let agent1 = dir.path().join("agent-1");
    let agent2 = dir.path().join("agent-2");
    let _l1 = std::os::unix::net::UnixListener::bind(&agent1).unwrap();
    let _l2 = std::os::unix::net::UnixListener::bind(&agent2).unwrap();
    let shared_link = pty_dir.join("ssh-agent");

    let start_fwd = |tid: &str| {
        let out = command(&["start", tid, "cat"])
            .env("KOMLA_PTY_DIR", &pty_dir)
            .env("KOMLA_FORWARD_AGENT", "1")
            .env("SSH_AUTH_SOCK", "/initial")
            .output()
            .unwrap();
        assert!(out.status.success(), "{out:?}");
        let info: Value = serde_json::from_slice(&out.stdout).unwrap();
        Run {
            id: tid.to_owned(),
            run: info["run"].as_str().unwrap().to_owned(),
            pty_dir: Some(pty_dir.clone()),
        }
    };
    let attach = |tid: &str, port: &str, sock: &std::path::Path| {
        let child = command(&["follow", tid, "current"])
            .env("KOMLA_PTY_DIR", &pty_dir)
            .env("KOMLA_VIEWER_PORT", port)
            .env("KOMLA_VIEWER_INSTALLATION", format!("desktop-{port}"))
            .env("KOMLA_VIEWER_INBOX", format!("/inbox/{port}"))
            .env("SSH_AUTH_SOCK", sock.to_str().unwrap())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut viewer = Viewer::read_stream(child, 32);
        viewer.read(17);
        viewer
    };

    let run1 = start_fwd(&id1);
    let _v1 = attach(&run1.id, "61021", &agent1);
    assert_eq!(
        std::fs::read_link(&shared_link).ok().as_deref(),
        Some(agent1.as_path())
    );

    let run2 = start_fwd(&id2);
    let mut v2 = attach(&run2.id, "61022", &agent2);
    assert_eq!(
        std::fs::read_link(&shared_link).ok().as_deref(),
        Some(agent2.as_path())
    );

    // When terminal 2's viewer disconnects, the shared link fails over to terminal 1's live agent.
    drop(v2.child.stdin.take());
    let _ = v2.child.wait();
    for _ in 0..1000 {
        if std::fs::read_link(&shared_link).ok().as_deref() == Some(agent1.as_path()) {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(
        std::fs::read_link(&shared_link).ok().as_deref(),
        Some(agent1.as_path())
    );
    assert!(!pty_dir.join(format!("{id2}.agent")).is_symlink());

    // Losing the socket alone must also fail over, even with both viewers attached.
    let _reattached = attach(&run2.id, "61023", &agent2);
    assert_eq!(std::fs::read_link(&shared_link).unwrap(), agent2);
    std::fs::remove_file(&agent2).unwrap();
    for _ in 0..1000 {
        if std::fs::read_link(&shared_link).ok().as_deref() == Some(agent1.as_path()) {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(std::fs::read_link(&shared_link).unwrap(), agent1);

    // Stop terminal 2 and terminal 1; once no forwarding terminals remain, shared link is removed.
    assert!(run2.stop());
    assert_eq!(
        std::fs::read_link(&shared_link).ok().as_deref(),
        Some(agent1.as_path())
    );
    assert!(run1.stop());
    assert!(!shared_link.is_symlink());
}

#[test]
fn shared_agent_handles_same_terminal_failover_non_forwarding_viewer_and_shared_socket() {
    let dir = tempfile::tempdir_in("/tmp").unwrap();
    let pty_dir = dir.path().join("pty");
    let id1 = format!("npty_{}", &id()[5..17]);
    let id2 = format!("npty_{}", &id()[5..17]);
    let agent1 = dir.path().join("agent-1");
    let agent2 = dir.path().join("agent-2");
    let _l1 = std::os::unix::net::UnixListener::bind(&agent1).unwrap();
    let _l2 = std::os::unix::net::UnixListener::bind(&agent2).unwrap();
    let shared_link = pty_dir.join("ssh-agent");

    let start_fwd = |tid: &str| {
        let out = command(&["start", tid, "cat"])
            .env("KOMLA_PTY_DIR", &pty_dir)
            .env("KOMLA_FORWARD_AGENT", "1")
            .env("SSH_AUTH_SOCK", "/initial")
            .output()
            .unwrap();
        assert!(out.status.success(), "{out:?}");
        let info: Value = serde_json::from_slice(&out.stdout).unwrap();
        Run {
            id: tid.to_owned(),
            run: info["run"].as_str().unwrap().to_owned(),
            pty_dir: Some(pty_dir.clone()),
        }
    };
    let attach = |tid: &str, port: &str, sock: Option<&std::path::Path>| {
        let mut cmd = command(&["follow", tid, "current"]);
        cmd.env("KOMLA_PTY_DIR", &pty_dir)
            .env("KOMLA_VIEWER_PORT", port)
            .env("KOMLA_VIEWER_INSTALLATION", format!("desktop-{port}"))
            .env("KOMLA_VIEWER_INBOX", format!("/inbox/{port}"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        if let Some(sock) = sock {
            cmd.env("SSH_AUTH_SOCK", sock.to_str().unwrap());
        } else {
            cmd.env_remove("SSH_AUTH_SOCK");
        }
        let child = cmd.spawn().unwrap();
        let mut viewer = Viewer::read_stream(child, 32);
        viewer.read(17);
        viewer
    };

    // 1. Two forwarding viewers on the same terminal: disconnecting the active
    //    viewer fails over to the remaining viewer and updates inspect output.
    let run1 = start_fwd(&id1);
    let mut v1a = attach(&run1.id, "61031", Some(&agent1));
    let mut v1b = attach(&run1.id, "61032", Some(&agent2));
    assert_eq!(
        std::fs::read_link(&shared_link).ok().as_deref(),
        Some(agent2.as_path())
    );
    drop(v1b.child.stdin.take());
    let _ = v1b.child.wait();
    for _ in 0..1000 {
        if std::fs::read_link(&shared_link).ok().as_deref() == Some(agent1.as_path()) {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(
        std::fs::read_link(&shared_link).ok().as_deref(),
        Some(agent1.as_path())
    );
    let out = command(&["inspect", &run1.id])
        .env("KOMLA_PTY_DIR", &pty_dir)
        .output()
        .unwrap();
    let info: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(info["route"]["agent"], agent1.to_str().unwrap());

    // A vanished socket must not redirect notifications to the older desktop.
    let _v1c = attach(&run1.id, "61036", Some(&agent2));
    assert_eq!(std::fs::read_link(&shared_link).unwrap(), agent2);
    std::fs::remove_file(&agent2).unwrap();
    for _ in 0..1000 {
        if std::fs::read_link(&shared_link).ok().as_deref() == Some(agent1.as_path()) {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(std::fs::read_link(&shared_link).unwrap(), agent1);
    let out = command(&["inspect", &run1.id])
        .env("KOMLA_PTY_DIR", &pty_dir)
        .output()
        .unwrap();
    let info: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(info["route"]["port"], 61036);

    // 2. Two terminals sharing the exact same live SSH_AUTH_SOCK path: stopping
    //    terminal 2 must keep the shared link pointing at that live socket.
    let run2 = start_fwd(&id2);
    let _v2 = attach(&run2.id, "61033", Some(&agent1));
    assert_eq!(
        std::fs::read_link(&shared_link).ok().as_deref(),
        Some(agent1.as_path())
    );
    // Attaching a non-forwarding viewer to terminal 2 clears terminal 2's own
    // link but preserves the shared link from terminal 1.
    let _v2_no_agent = attach(&run2.id, "61034", None);
    assert!(!pty_dir.join(format!("{id2}.agent")).is_symlink());
    assert_eq!(
        std::fs::read_link(&shared_link).ok().as_deref(),
        Some(agent1.as_path())
    );
    // Re-attach terminal 2 with the same live agent1, then stop terminal 2.
    let _v2_same = attach(&run2.id, "61035", Some(&agent1));
    assert!(run2.stop());
    assert_eq!(
        std::fs::read_link(&shared_link).ok().as_deref(),
        Some(agent1.as_path())
    );
    // The backup viewer leaves, but its listener remains reachable.
    drop(v1a.child.stdin.take());
    let _ = v1a.child.wait();
    for _ in 0..1000 {
        if !shared_link.is_symlink() {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(!shared_link.is_symlink());
    assert!(!pty_dir.join(format!("{id1}.agent")).is_symlink());
    assert!(run1.stop());
    assert!(!shared_link.is_symlink());
}

#[test]
fn rejects_relative_or_parent_traversal_pty_dir() {
    let out = command(&["list"])
        .env("KOMLA_PTY_DIR", "relative/pty")
        .output()
        .unwrap();
    assert!(!out.status.success());
    let out = command(&["list"])
        .env("KOMLA_PTY_DIR", "/tmp/../tmp/komla-pty-test")
        .output()
        .unwrap();
    assert!(!out.status.success());
}

#[test]
fn desktop_gets_the_exit_status_of_a_command_that_finished_before_follow() {
    let id = id();
    let dir = tempfile::tempdir().unwrap();
    let pid_file = dir.path().join("pid");
    let script = format!("echo finished; echo $$ > '{}'", pid_file.display());
    let out = command(&["start", &id, "sh", "-c", &script])
        .env("KOMLA_WAIT_FOR_VIEWER", "1")
        .output()
        .unwrap();
    assert!(out.status.success());
    let info: Value = serde_json::from_slice(&out.stdout).unwrap();
    let run = Run {
        id,
        run: info["run"].as_str().unwrap().to_owned(),
        pty_dir: None,
    };
    // Its process is gone only once the owner has seen it exit.
    let deadline = std::time::Instant::now() + Duration::from_secs(20);
    while !std::fs::read_to_string(&pid_file)
        .unwrap_or_default()
        .trim()
        .parse()
        .is_ok_and(|pid| unsafe { libc::kill(pid, 0) } != 0)
    {
        assert!(std::time::Instant::now() < deadline, "it never finished");
        std::thread::sleep(Duration::from_millis(10));
    }
    let mut viewer = Viewer::desktop(&run);
    assert!(String::from_utf8_lossy(&viewer.read(17)).contains("finished"));
    assert_eq!(viewer.read(20), 0i32.to_be_bytes());
}

#[test]
fn detached_schedules_follow_the_pty_owner() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("input");
    let run=Run::start(id(),&format!("printf '\\033]7501;state=idle:app=codex\\033\\\\ready'; read -r answer; printf '%s' \"$answer\" > '{}'; sleep 15",path.display()));
    let call = |request: Value| {
        let mut child = Command::new(env!("CARGO_BIN_EXE_komla"))
            .args(["__terminal-schedule", &run.id])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(request.to_string().as_bytes())
            .unwrap();
        let result = child.wait_with_output().unwrap();
        assert!(result.status.success(), "{result:?}");
        serde_json::from_slice::<Value>(&result.stdout).unwrap()
    };
    // Printed after the status, so the owner has read that too.
    let mut viewer = Viewer::attach(&run);
    let mut shown = viewer.read(17);
    while !shown.windows(5).any(|s| s == b"ready") {
        shown.extend(viewer.read(18));
    }
    drop(viewer);
    call(serde_json::json!({"promptThread":"thread-1"}));
    let cli = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_komla"))
            .args(["terminal", "schedule"])
            .args(args)
            .arg("--json")
            .env("KOMLA_TERMINAL_ID", &run.id)
            .env("KOMLA_REMOTE_WORKSPACE_DIR", dir.path())
            .env("CODEX_THREAD_ID", "thread-1")
            .env_remove("KOMLA_API_URL")
            .output()
            .unwrap()
    };
    let result = cli(&["--in", "2h", "test prompt"]);
    assert!(result.status.success(), "{result:?}");
    let saved: Value = serde_json::from_slice(&result.stdout).unwrap();
    let id = saved["reminders"][0]["id"].as_str().unwrap();
    assert_eq!(
        call(serde_json::json!({"request":{"action":"list"}})),
        saved
    );
    assert!(cli(&["run", id]).status.success());
    // The shell creates the file before it writes the answer to it.
    for _ in 0..100 {
        if std::fs::read_to_string(&path).is_ok_and(|answer| !answer.is_empty()) {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "test prompt");
    let list = call(serde_json::json!({"request":{"action":"list"}}));
    assert_eq!(list["reminders"], serde_json::json!([]));
    assert_eq!(list["completed"][0]["status"], "sent");
    assert!(run.stop());
    assert!(!cli(&["list"]).status.success());
}
