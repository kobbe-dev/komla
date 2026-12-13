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
        let mut child = run.stream();
        let mut out = child.stdout.take().unwrap();
        let (tx, frames) = mpsc::channel();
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
