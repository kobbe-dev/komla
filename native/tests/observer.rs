#![cfg(unix)]
use std::fs;
use std::os::fd::AsRawFd;
use std::process::Command;
use std::time::{Duration, Instant};

#[test]
fn detached_observer_serializes_starts_reloads_and_hands_off_without_tmux() {
    let dir = tempfile::tempdir().unwrap();
    let pointer = dir.path().join("current-config");
    let config = |name: &str, runtime: &str| {
        let path = dir.path().join(name);
        let config = serde_json::json!({
            "endpoint": "http://127.0.0.1:1/api/v1/ssh-workspace-status",
            "installationId": "observer-test",
            "workspaces": [],
            "observerRuntime": runtime.repeat(64),
            "startupGraceSeconds": 10,
            "hookInbox": dir.path().join("inbox")
        });
        fs::write(&path, config.to_string()).unwrap();
        fs::write(&pointer, path.to_str().unwrap()).unwrap();
        path
    };
    let start = |path: &std::path::Path| {
        Command::new(env!("CARGO_BIN_EXE_komla"))
            .env("PATH", dir.path())
            .arg("__companion-start")
            .arg(path)
            .spawn()
            .unwrap()
    };
    let first = config("one", "a");
    let children: Vec<_> = (0..4).map(|_| start(&first)).collect();
    for mut child in children {
        assert!(child.wait().unwrap().success());
    }
    let path = dir.path().join("observer.lock");
    let lock = fs::File::options().write(true).open(&path).unwrap();
    let unlocked = || unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) == 0 };
    assert!(!unlocked());
    let reload = config("two", "a");
    assert!(start(&reload).wait().unwrap().success());
    let upgrade = config("three", "b");
    assert!(start(&upgrade).wait().unwrap().success());
    assert_eq!(fs::read_to_string(path).unwrap(), "b".repeat(64));
    assert!(!unlocked());
    fs::remove_file(dir.path().join("observer.lock")).unwrap();
    let deadline = Instant::now() + Duration::from_secs(20);
    while !unlocked() {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn detached_phone_server_starts_replaces_and_revokes_without_tmux() {
    use std::net::{TcpListener, TcpStream};
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("config.json");
    let addr = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    fs::write(
        &config,
        serde_json::json!({
            "version":1,"port":addr.port(),"basePath":dir.path(),"hostName":"test",
            "tmuxSocket":"unused","nativeTerminals":true
        })
        .to_string(),
    )
    .unwrap();
    let command = |role: &str, path: &std::path::Path, runtime: Option<String>| {
        Command::new(env!("CARGO_BIN_EXE_komla"))
            .env("PATH", dir.path())
            .arg(role)
            .arg(path)
            .args(runtime)
            .status()
            .unwrap()
            .success()
    };
    let marker = dir.path().join("phone-runtime");
    fs::write(&marker, "b".repeat(64)).unwrap();
    assert!(!command("__phone-start", &config, Some("a".repeat(64))));
    for id in ["a", "a", "b"] {
        fs::write(&marker, id.repeat(64)).unwrap();
        assert!(command("__phone-start", &config, Some(id.repeat(64))));
        assert!(TcpStream::connect(addr).is_ok());
    }
    assert!(command("__phone-stop", dir.path(), None));
    assert!(!marker.exists());
    assert!(TcpStream::connect(addr).is_err());
    assert!(command("__phone-stop", dir.path(), None));
}
