//! One socket per terminal. A live owner holds its lock until *after* unlinking
//! the socket. Never unlink the lock file and split concurrent users of it.
use std::fs::{self, DirBuilder, File};
use std::io;
use std::os::fd::AsRawFd;
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, OpenOptionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::PathBuf;

use anyhow::{bail, ensure, Context, Result};

pub(super) fn directory() -> Result<PathBuf> {
    let uid = unsafe { libc::geteuid() };
    let path = match std::env::var_os("KOMLA_PTY_DIR").filter(|value| !value.is_empty()) {
        Some(dir) => {
            let custom = PathBuf::from(dir);
            ensure!(
                custom.is_absolute()
                    && !custom
                        .components()
                        .any(|c| matches!(c, std::path::Component::ParentDir)),
                "invalid KOMLA_PTY_DIR"
            );
            custom
        }
        None => PathBuf::from(format!("/tmp/komla-pty-{uid}")),
    };
    if let Err(e) = DirBuilder::new().mode(0o700).create(&path) {
        if e.kind() != io::ErrorKind::AlreadyExists {
            return Err(e.into());
        }
    }
    let meta = path.symlink_metadata()?;
    ensure!(
        meta.is_dir() && meta.uid() == uid && meta.mode() & 0o077 == 0,
        "unsafe PTY directory"
    );
    Ok(fs::canonicalize(&path)?)
}

pub fn shared_agent_path() -> Result<PathBuf> {
    Ok(directory()?.join("ssh-agent"))
}

pub fn path(id: &str) -> Result<PathBuf> {
    ensure!(
        (1..=64).contains(&id.len())
            && id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')),
        "invalid terminal ID"
    );
    Ok(directory()?.join(format!("{id}.sock")))
}

pub fn same_user(socket: &UnixStream) -> bool {
    #[cfg(any(target_os = "linux", target_os = "android"))]
    unsafe {
        let mut cred: libc::ucred = std::mem::zeroed();
        let mut size = std::mem::size_of_val(&cred) as libc::socklen_t;
        libc::getsockopt(
            socket.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            (&raw mut cred).cast(),
            &mut size,
        ) == 0
            && cred.uid == libc::geteuid()
    }
    #[cfg(not(any(target_os = "linux", target_os = "android")))]
    unsafe {
        let (mut uid, mut gid) = (0, 0);
        libc::getpeereid(socket.as_raw_fd(), &mut uid, &mut gid) == 0 && uid == libc::geteuid()
    }
}

pub struct Registration {
    pub listener: UnixListener,
    path: PathBuf,
    _lock: File,
}

impl Drop for Registration {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

pub fn bind(id: &str) -> Result<Registration> {
    let path = path(id)?;
    let lock = File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path.with_extension("lock"))?;
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        return Err(io::Error::last_os_error()).context("terminal is busy");
    }
    if path.try_exists()? {
        ensure!(
            path.symlink_metadata()?.file_type().is_socket(),
            "unexpected PTY directory entry"
        );
        match UnixStream::connect(&path) {
            Err(e) if e.kind() == io::ErrorKind::ConnectionRefused => fs::remove_file(&path)?,
            Err(e) => return Err(e.into()),
            Ok(_) => bail!("terminal is already running"),
        }
    }
    let listener = UnixListener::bind(&path)?;
    let registration = Registration {
        listener,
        path,
        _lock: lock,
    };
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(&registration.path, fs::Permissions::from_mode(0o600))?;
    registration.listener.set_nonblocking(true)?;
    Ok(registration)
}

pub fn list() -> Result<Vec<super::Session>> {
    let mut sessions = Vec::new();
    for entry in fs::read_dir(directory()?)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|s| s.strip_suffix(".sock")) else {
            continue;
        };
        match super::connect(id) {
            Ok((_, session)) => sessions.push(session),
            Err(error)
                if error.downcast_ref::<io::Error>().is_some_and(|e| {
                    matches!(
                        e.kind(),
                        io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
                    )
                }) =>
            {
                continue;
            }
            Err(error) => return Err(error),
        }
    }
    sessions.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(sessions)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn replaces_only_dead_sockets() {
        let id = format!("registry-test-{}", std::process::id());
        let path = path(&id).unwrap();
        let other = UnixListener::bind(&path).unwrap();
        assert!(bind(&id).is_err());
        drop(other);

        // A child forked by a parallel test can hold the listener until exec.
        // Confirm the socket is stale before testing that bind replaces it.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        loop {
            match UnixStream::connect(&path) {
                Err(e) if e.kind() == io::ErrorKind::ConnectionRefused => break,
                Err(e) => panic!("unexpected socket error: {e}"),
                Ok(_) => {
                    assert!(std::time::Instant::now() < deadline, "listener still live");
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
            }
        }
        let owner = bind(&id).unwrap();
        assert!(bind(&id).is_err());
        drop(owner);
        assert!(!path.exists());
    }
}
