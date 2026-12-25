//! Persistent terminals shared by SSH viewers and the host phone server.
mod graphics;
mod history;
mod join;
mod links;
mod owner;
mod protocol;
pub(crate) mod registry;
mod reports;
mod screen;
mod viewer;
use std::io::{self, BufRead, Read, Write};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{bail, ensure, Result};
use serde::{Deserialize, Serialize};

use protocol::*;

pub(crate) use viewer::Viewer;

pub(crate) fn is_native(id: &str) -> bool {
    id.strip_prefix("npty_").is_some_and(|suffix| {
        suffix.len() == 12
            && suffix
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    })
}

pub(crate) fn sessions() -> Result<Vec<Session>> {
    Ok(registry::list()?
        .into_iter()
        .filter(|s| is_native(&s.id))
        .collect())
}

pub(crate) fn exists(id: &str) -> bool {
    connect(id).is_ok()
}

fn missing(error: &anyhow::Error) -> bool {
    error.downcast_ref::<io::Error>().is_some_and(|e| {
        matches!(
            e.kind(),
            io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
        )
    })
}

pub(crate) fn stop(id: &str) -> Result<()> {
    let (mut socket, session) = match connect(id) {
        Err(err) if missing(&err) => return Ok(()),
        result => result?,
    };
    request(&mut socket, STOP, &session.key())?;
    ensure!(read_response(&mut socket)?[0] == EXIT, "stop failed");
    Ok(())
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct DesktopRoute {
    port: u16,
    pub inbox: Option<String>,
    installation: Option<String>,
    agent: Option<String>,
    #[serde(default)]
    background: bool,
}

impl DesktopRoute {
    pub fn api_url(&self, id: &str) -> String {
        format!("http://127.0.0.1:{}/terminals/{id}", self.port)
    }

    fn viewer() -> Option<Self> {
        let port = std::env::var("KOMLA_VIEWER_PORT")
            .ok()?
            .parse::<u16>()
            .ok()?;
        Some(Self {
            port,
            inbox: std::env::var("KOMLA_VIEWER_INBOX")
                .ok()
                .filter(|v| !v.is_empty()),
            installation: std::env::var("KOMLA_VIEWER_INSTALLATION")
                .ok()
                .filter(|v| !v.is_empty()),
            background: std::env::var("KOMLA_BACKGROUND_VIEWER").as_deref() == Ok("1"),
            agent: std::env::var("SSH_AUTH_SOCK")
                .ok()
                .filter(|v| !v.is_empty()),
        })
    }
}

pub(crate) fn desktop_route(id: &str) -> Option<(String, Option<String>)> {
    let route = desktop_session(id)?.route?;
    Some((route.api_url(id), route.inbox))
}

pub(crate) fn desktop_session(id: &str) -> Option<Session> {
    if !is_native(id) {
        return None;
    }
    Some(connect(id).ok()?.1)
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Session {
    version: u8,
    pub(crate) id: String,
    run: String,
    pid: u32,
    #[serde(default)]
    resync: bool,
    #[serde(default)]
    routing: bool,
    #[serde(default)]
    passive_viewers: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) route: Option<DesktopRoute>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) installation: Option<String>,
}

impl Session {
    fn new(id: &str, pid: u32) -> Result<Self> {
        let mut random = [0; 16];
        getrandom::getrandom(&mut random)?;
        Ok(Self {
            version: VERSION,
            id: id.to_owned(),
            run: format!("{:032x}", u128::from_be_bytes(random)),
            pid,
            resync: true,
            routing: true,
            passive_viewers: true,
            route: None,
            installation: std::env::var("KOMLA_INSTALLATION_KEY").ok(),
        })
    }

    fn key(&self) -> Vec<u8> {
        let mut key = vec![VERSION];
        key.extend_from_slice(self.run.as_bytes());
        key
    }
}

fn connect(id: &str) -> Result<(UnixStream, Session)> {
    let mut socket = UnixStream::connect(registry::path(id)?)?;
    ensure!(registry::same_user(&socket), "unexpected PTY owner");
    socket.set_read_timeout(Some(Duration::from_secs(3)))?;
    let hello = read_response(&mut socket)?;
    ensure!(hello[0] == HELLO, "missing PTY handshake");
    let session: Session = serde_json::from_slice(&hello[9..])?;
    ensure!(
        session.version == VERSION && session.id == id,
        "incompatible PTY owner"
    );
    Ok((socket, session))
}

// Offline launches are siblings of the calling agent. Only pass shell basics
// here. The launch script exports the new terminal's own Komla environment.
pub(crate) fn start_workspace_owner(
    id: &str,
    program: &[String],
    installation: Option<&str>,
) -> Result<Session> {
    let mut command = Command::new(std::env::current_exe()?);
    command.env_clear();
    for key in [
        "HOME",
        "USER",
        "LOGNAME",
        "SHELL",
        "PATH",
        "LANG",
        "LC_ALL",
        "LC_CTYPE",
        "TMPDIR",
        "KOMLA_PTY_DIR",
    ] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    // Workspaces created offline (phone / CLI / MCP) have no Desktop SSH
    // connection yet; wire the shared agent link without blocking startup so
    // any live or later-attaching forwarding Desktop provides SSH keys.
    command.env("KOMLA_FORWARD_AGENT", "deferred");
    start_owner(command, id, program, installation)
}

fn start_owner(
    mut command: Command,
    id: &str,
    program: &[String],
    installation: Option<&str>,
) -> Result<Session> {
    registry::path(id)?;
    if let Some(key) = installation {
        command.env("KOMLA_INSTALLATION_KEY", key);
    } else {
        command.env_remove("KOMLA_INSTALLATION_KEY");
    }
    command
        // The phone service can itself run inside tmux. Its socket and
        // pane never belong to the independently owned native shell.
        .env_remove("TMUX")
        .env_remove("TMUX_PANE")
        .args(["__remote-pty", "owner", id])
        .stdin(Stdio::piped())
        .stderr(Stdio::null())
        .stdout(Stdio::piped());
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut child = command.spawn()?;
    // The owner can outlive the command by days. Keep prompts and exported
    // environment values out of its process listing.
    serde_json::to_writer(child.stdin.take().unwrap(), program)?;
    let mut reply = String::new();
    child.stdout.take().unwrap().read_to_string(&mut reply)?;
    if reply.is_empty() {
        let _ = child.wait();
        bail!("terminal failed to start, check existing run with inspect");
    }
    let session: Session = serde_json::from_str(&reply)?;
    // A long-running phone server must reap its children when owners exit.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(session)
}

fn subscribe(
    socket: &mut UnixStream,
    session: &Session,
    size: Size,
    recover: bool,
) -> Result<Vec<u8>> {
    let mut key = session.key();
    key.extend_from_slice(&size.bytes());
    let kind = if recover && session.resync {
        ATTACH_RECOVERABLE
    } else {
        ATTACH
    };
    let mut legacy_agent = None;
    // A previous owner only understands the original four-byte size.
    if recover {
        if let Some(route) = DesktopRoute::viewer() {
            ensure!(
                !route.background || session.passive_viewers,
                "owner requires foreground attachment"
            );
            if session.routing {
                key.extend(serde_json::to_vec(&route)?);
            } else if let Some(link) = std::env::var_os("KOMLA_LEGACY_AGENT_LINK") {
                // Older owners rely on the attaching SSH helper to update this link.
                let link = std::path::PathBuf::from(link);
                ensure!(
                    link.file_name().and_then(|n| n.to_str()) == Some(session.id.as_str()),
                    "unexpected legacy agent link"
                );
                // A terminal created without forwarding has no link directory.
                if link.parent().is_some_and(|parent| parent.is_dir()) {
                    legacy_agent = Some((link, route.agent));
                }
            }
        }
    }
    request(socket, kind, &key)?;
    let first = read_response(socket)?;
    ensure!(
        first[0] == SNAPSHOT && first.len() >= 13,
        "expected PTY snapshot"
    );
    if let Err(error) = socket.set_read_timeout(None) {
        // On macOS a short-lived owner can close after queuing SNAPSHOT and
        // EXIT. Clearing SO_RCVTIMEO then returns EINVAL. Drain the queued
        // frames so the viewer still receives the command's exit status.
        if !cfg!(target_os = "macos") || error.raw_os_error() != Some(libc::EINVAL) {
            return Err(error.into());
        }
    }
    // A rejected viewer must not take credentials away from an existing one.
    if let Some((link, agent)) = legacy_agent {
        owner::point_agent(&link, agent.as_deref())?;
    }
    Ok(first)
}

fn attach(mut socket: UnixStream, session: &Session, size: Size, action: &str) -> Result<()> {
    let framed = action != "attach";
    let first = subscribe(&mut socket, session, size, action == "follow")?;
    let mut input = socket.try_clone()?;
    let stdin_closed = Arc::new(AtomicBool::new(false));
    let closed = Arc::clone(&stdin_closed);
    std::thread::spawn(move || {
        let mut stdin = io::stdin().lock();
        if framed {
            let _ = io::copy(&mut stdin, &mut input);
        } else {
            let mut buf = [0; 16384];
            while let Ok(n) = stdin.read(&mut buf) {
                if n == 0 {
                    closed.store(true, Ordering::Release);
                    break;
                }
                if request(&mut input, INPUT, &buf[..n]).is_err() {
                    break;
                }
            }
        }
        let _ = input.shutdown(std::net::Shutdown::Write);
    });
    let mut output = io::stdout().lock();
    if framed {
        output.write_all(&(first.len() as u32).to_be_bytes())?;
        output.write_all(&first)?;
        output.flush()?;
        let mut buf = [0; 16384];
        loop {
            let n = socket.read(&mut buf)?;
            if n == 0 {
                break;
            }
            output.write_all(&buf[..n])?;
            output.flush()?;
        }
    } else {
        output.write_all(&first[13..])?;
        output.flush()?;
        raw_events(io::BufReader::new(socket), &mut output, &stdin_closed)?;
    }
    Ok(())
}

fn raw_events(
    mut reader: impl BufRead,
    output: &mut impl Write,
    stdin_closed: &AtomicBool,
) -> Result<()> {
    // The owner closes this viewer after stdin EOF. Only accept EOF between
    // events so a partial length or payload still fails in read_response.
    while !reader.fill_buf()?.is_empty() {
        let event = read_response(&mut reader)?;
        match event[0] {
            OUTPUT => {
                output.write_all(&event[9..])?;
                output.flush()?;
            }
            EXIT => return Ok(()),
            SIZE => (),
            _ => bail!("unexpected PTY event"),
        }
    }
    ensure!(
        stdin_closed.load(Ordering::Acquire),
        "PTY owner disconnected"
    );
    Ok(())
}

pub fn run(args: &[String]) -> Result<()> {
    match args.first().map(String::as_str) {
        Some(action @ ("start" | "ensure")) if args.len() >= 3 => {
            if action == "ensure" {
                match connect(&args[1]) {
                    Ok((_, session)) => {
                        println!("{}", serde_json::to_string(&session)?);
                        return Ok(());
                    }
                    Err(error) if missing(&error) => (),
                    Err(error) => return Err(error),
                }
            }
            let session = start_owner(
                Command::new(std::env::current_exe()?),
                &args[1],
                &args[2..],
                std::env::var("KOMLA_INSTALLATION_KEY").ok().as_deref(),
            )?;
            println!("{}", serde_json::to_string(&session)?);
            Ok(())
        }
        Some("join") if args.len() == 2 => join::join(&args[1]),
        Some("search") if args.len() == 2 => {
            let (mut socket, session) = connect(&args[1])?;
            let mut query = String::new();
            io::stdin().take(4097).read_to_string(&mut query)?;
            ensure!(
                !query.is_empty() && query.len() <= 4096,
                "expected search text on stdin (up to 4096 bytes)"
            );
            let mut key = session.key();
            key.extend_from_slice(query.as_bytes());
            request(&mut socket, SEARCH, &key)?;
            let result = read_response(&mut socket)?;
            ensure!(result[0] == MATCHES, "expected search results");
            io::stdout().write_all(&result[9..])?;
            Ok(())
        }
        Some("roots") if args.len() == 1 => {
            for session in sessions()? {
                println!("{} {}", session.id, session.pid);
            }
            Ok(())
        }
        Some("owner") if args.len() == 2 => {
            let program: Vec<String> = serde_json::from_reader(io::stdin().lock())?;
            ensure!(!program.is_empty(), "expected PTY program");
            owner::serve(&args[1], &program)
        }
        Some("list") if args.len() == 1 => {
            println!("{}", serde_json::to_string(&registry::list()?)?);
            Ok(())
        }
        Some("inspect") if args.len() == 2 => {
            println!("{}", serde_json::to_string(&connect(&args[1])?.1)?);
            Ok(())
        }
        Some(action @ ("attach" | "stream" | "follow" | "stop")) if args.len() >= 3 => {
            let (mut socket, session) = connect(&args[1])?;
            // A reconnect can select the live run on this very socket. A start,
            // replacement or explicit stop must still match its original run.
            ensure!(
                args[2] == session.run || (action == "follow" && args[2] == "current"),
                "stale terminal run"
            );
            if action == "stop" {
                ensure!(args.len() == 3, "unexpected stop arguments");
                request(&mut socket, STOP, &session.key())?;
                ensure!(read_response(&mut socket)?[0] == EXIT, "stop failed");
                return Ok(());
            }
            let size = match &args[3..] {
                [] => Size(screen::COLS, screen::ROWS),
                [cols, rows] => Size(cols.parse()?, rows.parse()?),
                _ => bail!("expected cols and rows"),
            };
            ensure!(
                Size::from_bytes(&size.bytes()).is_some(),
                "invalid terminal size"
            );
            attach(socket, &session, size, action)
        }
        Some("snapshot") if cfg!(debug_assertions) => {
            let mut screen = screen::Screen::new();
            let mut input = io::stdin().lock();
            let mut chunk = [0; 7];
            loop {
                let n = input.read(&mut chunk)?;
                if n == 0 {
                    break;
                }
                screen.feed(&chunk[..n], true);
            }
            io::stdout().write_all(&screen.snapshot())?;
            Ok(())
        }
        _ => bail!(
            "expected start/ensure ID PROGRAM [ARG...], list, inspect ID, \
             stop ID RUN, or attach/stream/follow ID RUN [COLS ROWS]"
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn raw_attach_requires_complete_events_even_after_stdin_eof() {
        let closed = AtomicBool::new(true);
        let frame = response(OUTPUT, 1, b"last");
        for end in 1..frame.len() {
            assert!(raw_events(&frame[..end], &mut io::sink(), &closed).is_err());
        }
        assert!(raw_events(&[0, 0, 0, 8][..], &mut io::sink(), &closed).is_err());
        let mut output = Vec::new();
        raw_events(&frame[..], &mut output, &closed).unwrap();
        assert_eq!(output, b"last");
        assert!(raw_events(&frame[..], &mut io::sink(), &AtomicBool::new(false)).is_err());
    }
}
