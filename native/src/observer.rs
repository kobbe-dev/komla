//! One detached observer per installation. A replacement waits for the old
//! runtime to notice current-config and drop its lock. Never signal a PID
//! read from disk, or couple the observer's lifetime to a terminal owner.
use std::fs::{self, File};
use std::io::{self, BufRead, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{FileExt, MetadataExt, OpenOptionsExt};
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use anyhow::{ensure, Context, Result};

pub fn start(owner: &str, args: &[String]) -> Result<()> {
    let mut command = Command::new(std::env::current_exe()?);
    command
        .arg(owner)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env_remove("TMUX")
        .env_remove("TMUX_PANE");
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut child = command.spawn()?;
    let mut reply = String::new();
    io::BufReader::new(child.stdout.take().unwrap()).read_line(&mut reply)?;
    if reply != "ready\n" {
        let _ = child.wait();
        anyhow::bail!("detached service failed to start");
    }
    Ok(())
}

pub fn acquire(path: &str, runtime: Option<&str>) -> Result<Option<File>> {
    ensure!(
        runtime.is_none_or(|id| id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit())),
        "invalid observer runtime"
    );
    let config = Path::new(path);
    let lock_path = config.with_file_name("observer.lock");
    if runtime.is_none() && !lock_path.try_exists()? {
        return Ok(None);
    }
    acquire_lock(&lock_path, runtime, || {
        ensure!(
            fs::read_to_string(config.with_file_name("current-config"))?.trim_end() == path,
            "observer config superseded"
        );
        Ok(())
    })
}

pub fn acquire_lock(
    lock_path: &Path,
    runtime: Option<&str>,
    check: impl Fn() -> Result<()>,
) -> Result<Option<File>> {
    let lock = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(lock_path)?;
    let metadata = lock.metadata()?;
    ensure!(
        metadata.is_file() && metadata.nlink() == 1,
        "invalid observer lock"
    );
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        check()?;
        if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
            // The desktop waits for tmux to clear the native runtime ID
            // only once the replacement has opened the inbox.
            if runtime.is_some() {
                lock.set_len(0)?;
            }
            return Ok(Some(lock));
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::WouldBlock {
            return Err(error).context("lock observer");
        }
        let mut current = [0; 64];
        if lock.read_at(&mut current, 0)? == current.len()
            && runtime.is_some_and(|id| current == id.as_bytes())
        {
            ready()?;
            return Ok(None);
        }
        ensure!(Instant::now() < deadline, "previous observer did not exit");
        std::thread::sleep(Duration::from_millis(50));
    }
}

pub fn ready() -> Result<()> {
    io::stdout().write_all(b"ready\n")?;
    io::stdout().flush()?;
    if unsafe { libc::dup2(2, 1) } < 0 {
        return Err(io::Error::last_os_error().into());
    }
    Ok(())
}
