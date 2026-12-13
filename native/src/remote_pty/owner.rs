use super::{protocol::*, registry, DesktopRoute, Session};
use std::collections::VecDeque;
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, RawFd};
use std::os::unix::net::{UnixListener, UnixStream};
use std::os::unix::process::CommandExt;
use std::os::unix::process::ExitStatusExt;
use std::process::{Child, Command};
use std::time::{Duration, Instant};

use super::screen::{Screen, COLS, ROWS};

fn spawn(args: &[String], agent_link: Option<&std::path::Path>) -> io::Result<(File, Child)> {
    let (mut master, mut slave) = (-1, -1);
    let mut size = libc::winsize {
        ws_row: ROWS,
        ws_col: COLS,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    if unsafe {
        libc::openpty(
            &mut master,
            &mut slave,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &raw mut size,
        )
    } < 0
    {
        return Err(io::Error::last_os_error());
    }
    let master = unsafe { File::from_raw_fd(master) };
    let slave = unsafe { File::from_raw_fd(slave) };
    for fd in [master.as_raw_fd(), slave.as_raw_fd()] {
        if unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) } < 0 {
            return Err(io::Error::last_os_error());
        }
    }
    if unsafe { libc::fcntl(master.as_raw_fd(), libc::F_SETFL, libc::O_NONBLOCK) } < 0 {
        return Err(io::Error::last_os_error());
    }
    // The creation SSH connection closes as soon as the owner replies. When
    // forwarding, wait for the viewer's live socket before running login files
    // or a command such as git fetch. Never interpolate a command into the gate.
    let mut cmd = if let Some(link) = agent_link {
        let mut shell = Command::new("/bin/sh");
        shell
            .env("SSH_AUTH_SOCK", link)
            .args([
                "-c",
                r#"
          i=0
          while [ ! -S "$SSH_AUTH_SOCK" ] && [ "$i" -lt 200 ]; do
            sleep 0.05
            i=$((i + 1))
          done
          exec "$@"
        "#,
                "komla",
            ])
            .args(args);
        shell
    } else {
        let mut program = Command::new(&args[0]);
        program.args(&args[1..]);
        program
    };
    cmd.env_remove("KOMLA_FORWARD_AGENT")
        .env_remove("KOMLA_WAIT_FOR_VIEWER")
        .env("TERM", "xterm-256color")
        // Match desktop PTYs so Codex can detect inline graphics before a viewer attaches.
        .env("TERM_PROGRAM", "Komla-kitty")
        .stdin(slave.try_clone()?)
        .stdout(slave.try_clone()?)
        .stderr(slave);
    unsafe {
        cmd.pre_exec(|| {
            if libc::setsid() < 0 || libc::ioctl(0, libc::TIOCSCTTY as _, 0) < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    Ok((master, cmd.spawn()?))
}

fn watch(fd: RawFd, queued: bool) -> libc::pollfd {
    libc::pollfd {
        fd,
        events: libc::POLLIN | if queued { libc::POLLOUT } else { 0 },
        revents: 0,
    }
}

fn flush(writer: &mut impl Write, queue: &mut VecDeque<u8>) -> io::Result<()> {
    match writer.write(queue.as_slices().0) {
        Ok(n) => {
            queue.drain(..n);
            Ok(())
        }
        Err(e) if e.kind() == io::ErrorKind::WouldBlock => Ok(()),
        Err(e) => Err(e),
    }
}

const MAX_VIEWERS: usize = 16;
// Leave room for inspection and stop even when all viewer slots are used.
const MAX_CLIENTS: usize = MAX_VIEWERS + 4;
const MAX_INPUT: usize = 1024 * 1024;
const MAX_BACKLOG: usize = 1024 * 1024;

struct Client {
    socket: UnixStream,
    input: Vec<u8>,
    output: VecDeque<u8>,
    snapshot_pending: usize,
    size: Option<Size>,
    connected: Instant,
    closed: bool,
    hung_up: bool,
    recoverable: bool,
    needs_snapshot: bool,
    status_revision: u64,
    route: Option<DesktopRoute>,
}

impl Client {
    fn new(socket: UnixStream, hello: &[u8]) -> Self {
        Self {
            socket,
            input: Vec::new(),
            snapshot_pending: 0,
            output: hello.iter().copied().collect(),
            size: None,
            connected: Instant::now(),
            closed: false,
            hung_up: false,
            recoverable: false,
            needs_snapshot: false,
            status_revision: 0,
            route: None,
        }
    }

    fn poll(&mut self, ready: i16, buf: &mut [u8]) -> io::Result<()> {
        if self.size.is_none() && self.connected.elapsed() > Duration::from_secs(5) {
            self.closed = true;
        }
        if ready & libc::POLLOUT != 0 {
            let before = self.output.len();
            flush(&mut self.socket, &mut self.output)?;
            self.snapshot_pending = self
                .snapshot_pending
                .saturating_sub(before - self.output.len());
        }
        if ready & (libc::POLLIN | libc::POLLHUP | libc::POLLERR) != 0 {
            match self.socket.read(buf) {
                Ok(0) => self.closed = true,
                Ok(n) => self.input.extend_from_slice(&buf[..n]),
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => (),
                Err(e) => return Err(e),
            }
        }
        Ok(())
    }

    fn next(&mut self) -> Option<Vec<u8>> {
        let header = self.input.get(..4)?;
        let len = u32::from_be_bytes(header.try_into().unwrap()) as usize;
        if !(1..=MAX_REQUEST).contains(&len) {
            self.closed = true;
            return None;
        }
        if self.input.len() < len + 4 {
            return None;
        }
        let data = self.input[4..4 + len].to_vec();
        self.input.drain(..4 + len);
        Some(data)
    }
}

struct Terminal {
    master: File,
    screen: Screen,
    reports: super::reports::Reports,
    size: Size,
    clients: Vec<Client>,
    seq: u64,
    input: VecDeque<u8>,
    key: Vec<u8>,
    hello: Vec<u8>,
    session: Session,
    agent_link: Option<std::path::PathBuf>,
}

impl Terminal {
    fn broadcast(&mut self, kind: u8, payload: &[u8]) {
        self.seq += 1;
        let mut frame = None;
        for client in &mut self.clients {
            if client.size.is_some() && !client.closed && !client.needs_snapshot {
                let frame = frame.get_or_insert_with(|| response(kind, self.seq, payload));
                if client.output.len() - client.snapshot_pending + frame.len() > MAX_BACKLOG {
                    // A partially written frame must finish. Skip new events until
                    // the backlog drains, then replace the screen at one sequence.
                    if client.recoverable {
                        client.needs_snapshot = true;
                    } else {
                        client.closed = true;
                    }
                } else {
                    client.output.extend(frame.iter().copied());
                    client.status_revision = self.reports.revision;
                }
            }
        }
    }

    fn snapshot(&self, kind: u8, missed_status: bool) -> Option<Vec<u8>> {
        let mut snapshot = self.size.bytes().to_vec();
        snapshot.extend(self.reports.replay(missed_status));
        snapshot.extend(self.screen.snapshot());
        (snapshot.len() + 9 <= MAX_RESPONSE).then(|| response(kind, self.seq, &snapshot))
    }

    fn recover_viewers(&mut self, exiting: bool) {
        let mut snapshots = [None, None];
        for i in 0..self.clients.len() {
            let client = &self.clients[i];
            if client.closed || !client.needs_snapshot || (!exiting && !client.output.is_empty()) {
                continue;
            }
            let missed_status = client.status_revision != self.reports.revision;
            let frame = snapshots[usize::from(missed_status)]
                .get_or_insert_with(|| self.snapshot(RESYNC, missed_status));
            let client = &mut self.clients[i];
            if let Some(frame) = frame {
                client.output.extend(frame.iter().copied());
                client.snapshot_pending = frame.len();
                client.status_revision = self.reports.revision;
                client.needs_snapshot = false;
            } else {
                client.closed = true;
            }
        }
    }

    fn resize(&mut self, size: Size) -> bool {
        if self.size == size {
            return true;
        }
        let ws = libc::winsize {
            ws_row: size.1,
            ws_col: size.0,
            ws_xpixel: 0,
            ws_ypixel: 0,
        };
        if unsafe { libc::ioctl(self.master.as_raw_fd(), libc::TIOCSWINSZ as _, &ws) } < 0 {
            return false;
        }
        self.size = size;
        self.screen.resize(size.0, size.1);
        self.broadcast(SIZE, &size.bytes());
        true
    }

    // Only desktop viewers claim a route. Phone and raw viewers keep the active desktop.
    fn activate(&mut self, i: usize) -> io::Result<()> {
        let Some(route) = &self.clients[i].route else {
            return Ok(());
        };
        if self.session.route.as_ref() == Some(route) {
            return Ok(());
        }
        if let Some(link) = &self.agent_link {
            point_agent(link, route.agent.as_deref())?;
        }
        self.session.installation.clone_from(&route.installation);
        self.session.route = Some(route.clone());
        self.hello = response(HELLO, 0, &serde_json::to_vec(&self.session)?);
        Ok(())
    }

    fn handle(&mut self, i: usize, frame: &[u8]) -> Action {
        let (&kind, body) = frame.split_first().unwrap();
        let Some(last_size) = self.clients[i].size else {
            let Some(payload) = body.strip_prefix(self.key.as_slice()) else {
                return Action::Close;
            };
            if kind == STOP && payload.is_empty() {
                return Action::Stop;
            }
            if kind == SEARCH
                && (1..=4096).contains(&payload.len())
                && self.clients[i].snapshot_pending == 0
            {
                let Ok(query) = std::str::from_utf8(payload) else {
                    return Action::Close;
                };
                let matches = self.screen.search(query);
                let client = &mut self.clients[i];
                client.output.extend(response(MATCHES, self.seq, &matches));
                client.snapshot_pending = client.output.len();
                return Action::Continue;
            }
            let Some((size, route)) = payload.split_at_checked(4) else {
                return Action::Close;
            };
            if !route.is_empty() {
                let Ok(mut desktop) = serde_json::from_slice::<DesktopRoute>(route) else {
                    return Action::Close;
                };
                if kind != ATTACH_RECOVERABLE {
                    return Action::Close;
                }
                // A nested viewer may inherit our stable link. Remember the
                // actual socket now, before another viewer takes over.
                if let Some(link) = &self.agent_link {
                    if desktop.agent.as_deref().map(std::path::Path::new) == Some(link) {
                        desktop.agent = std::fs::read_link(link)
                            .ok()
                            .and_then(|path| path.into_os_string().into_string().ok());
                    }
                }
                self.clients[i].route = Some(desktop);
            }
            let Some(size) = Size::from_bytes(size) else {
                return Action::Close;
            };
            if !matches!(kind, ATTACH | ATTACH_RECOVERABLE)
                || self.clients.iter().filter(|c| c.size.is_some()).count() >= MAX_VIEWERS
                || !self.resize(size)
            {
                return Action::Close;
            }
            // The poll loop is the only writer. No output or resize can slip
            // between capturing the snapshot and registering this subscriber.
            let Some(frame) = self.snapshot(SNAPSHOT, false) else {
                return Action::Close;
            };
            if self.activate(i).is_err() {
                return Action::Close;
            }
            let client = &mut self.clients[i];
            client.output.extend(frame);
            // Snapshots have their own MAX_RESPONSE bound, separate from live output.
            client.snapshot_pending = client.output.len();
            client.status_revision = self.reports.revision;
            client.recoverable = kind == ATTACH_RECOVERABLE;
            client.size = Some(size);
            return Action::Continue;
        };
        match kind {
            INPUT if !body.is_empty() && self.input.len() + body.len() <= MAX_INPUT => {
                if self.activate(i).is_err() || !self.resize(last_size) {
                    return Action::Close;
                }
                self.input.extend(body);
            }
            RESIZE => {
                let Some(size) = Size::from_bytes(body) else {
                    return Action::Close;
                };
                if !self.resize(size) {
                    return Action::Close;
                }
                self.clients[i].size = Some(size);
            }
            DETACH if body.is_empty() => return Action::Close,
            _ => return Action::Close,
        }
        Action::Continue
    }

    fn output(&mut self, data: &[u8]) {
        if data.is_empty() {
            return;
        }
        self.broadcast(OUTPUT, data);
        let detached = !self
            .clients
            .iter()
            .any(|c| c.size.is_some() && !c.closed && !c.hung_up && !c.needs_snapshot);
        let replies = self.screen.feed(data, detached);
        if self.input.len() + replies.len() <= MAX_INPUT {
            self.input.extend(replies);
        }
    }

    fn relay(&mut self, listener: &UnixListener, child: &mut Child) -> io::Result<Option<usize>> {
        let mut buf = [0; 16384];
        let mut eof = false;
        let mut wait_for_viewer = std::env::var_os("KOMLA_WAIT_FOR_VIEWER").is_some();
        let mut exited = None;
        loop {
            let mut fds = vec![
                watch(listener.as_raw_fd(), false),
                watch(
                    if eof { -1 } else { self.master.as_raw_fd() },
                    !self.input.is_empty(),
                ),
            ];
            fds.extend(
                self.clients
                    .iter()
                    .map(|c| watch(c.socket.as_raw_fd(), !c.output.is_empty())),
            );
            if unsafe { libc::poll(fds.as_mut_ptr(), fds.len() as _, 100) } < 0 {
                let e = io::Error::last_os_error();
                if e.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                return Err(e);
            }
            // A hung-up viewer cannot reply, but its final input may
            // still be buffered. Let Client::poll drain it before closing.
            for (client, fd) in self.clients.iter_mut().zip(&fds[2..]) {
                client.hung_up = fd.revents & (libc::POLLHUP | libc::POLLERR) != 0;
            }
            let extra = self.reports.tick(self.master.as_raw_fd());
            self.output(&extra);
            if fds[1].revents & libc::POLLOUT != 0 {
                if let Err(e) = flush(&mut self.master, &mut self.input) {
                    if e.raw_os_error() != Some(libc::EIO) {
                        return Err(e);
                    }
                    self.input.clear();
                }
            }
            if fds[1].revents != 0 {
                match self.master.read(&mut buf) {
                    // A running program can close its terminal descriptors.
                    // Keep servicing stop requests until the leader exits.
                    Ok(0) => eof = true,
                    Ok(n) => {
                        let filtered = self.reports.feed(self.master.as_raw_fd(), &buf[..n]);
                        for _ in 0..filtered.queries {
                            let reply = crate::pty_proxy::QUERY_REPLY;
                            if self.input.len() + reply.len() <= MAX_INPUT {
                                self.input.extend(reply);
                            }
                        }
                        self.output(&filtered.output);
                    }
                    Err(e) if e.raw_os_error() == Some(libc::EIO) => eof = true,
                    Err(e) if e.kind() == io::ErrorKind::WouldBlock => (),
                    Err(e) => return Err(e),
                }
            } else if child.try_wait()?.is_some() {
                // A short command can finish between launch and the second SSH
                // request. Give the first viewer time to collect its screen and status.
                eof = true;
                if !wait_for_viewer
                    || exited.get_or_insert_with(Instant::now).elapsed() >= Duration::from_secs(10)
                {
                    break;
                }
            }
            for (i, fd) in fds[2..].iter().enumerate() {
                if self.clients[i].poll(fd.revents, &mut buf).is_err() {
                    self.clients[i].closed = true;
                }
                while !self.clients[i].closed {
                    let Some(frame) = self.clients[i].next() else {
                        break;
                    };
                    match self.handle(i, &frame) {
                        Action::Close => self.clients[i].closed = true,
                        Action::Stop => return Ok(Some(i)),
                        Action::Continue => (),
                    }
                }
            }
            if self.clients.iter().any(|c| c.size.is_some()) {
                wait_for_viewer = false;
            }
            self.recover_viewers(false);
            self.clients.retain(|c| !c.closed);
            if fds[0].revents != 0 {
                if let Ok((socket, _)) = listener.accept() {
                    if self.clients.len() < MAX_CLIENTS
                        && registry::same_user(&socket)
                        && socket.set_nonblocking(true).is_ok()
                    {
                        self.clients.push(Client::new(socket, &self.hello));
                    }
                }
            }
        }
        let tail = self.reports.flush();
        self.output(&tail);
        Ok(None)
    }
}

enum Action {
    Continue,
    Close,
    Stop,
}

pub(super) fn point_agent(link: &std::path::Path, socket: Option<&str>) -> io::Result<()> {
    if let Some(socket) = socket {
        if std::path::Path::new(socket) == link {
            return Ok(());
        }
        let staging = link.with_extension(std::process::id().to_string());
        std::os::unix::fs::symlink(socket, &staging)?;
        std::fs::rename(&staging, link).inspect_err(|_| {
            let _ = std::fs::remove_file(&staging);
        })?;
    } else if link.is_symlink() {
        std::fs::remove_file(link)?;
    }
    Ok(())
}

pub fn serve(id: &str, args: &[String]) -> anyhow::Result<()> {
    let registration = registry::bind(id)?;
    // Keep this path short even when the workspace lives under a long home path.
    // The containing directory is private and the owner lock excludes other runs.
    let agent_link = if std::env::var_os("KOMLA_FORWARD_AGENT").is_some()
        && std::env::var_os("SSH_AUTH_SOCK").is_some_and(|s| !s.is_empty())
    {
        let link = registry::path(id)?.with_extension("agent");
        point_agent(&link, None)?;
        Some(link)
    } else {
        None
    };
    let (master, mut child) = spawn(args, agent_link.as_deref())?;
    let session = Session::new(id, child.id())?;
    let info = serde_json::to_vec(&session)?;
    // A caller can lose SSH before reading this. It can inspect the stable
    // ID later. Never terminate the shell just because the reply was lost.
    let _ = io::stdout().write_all(&info);
    let _ = io::stdout().flush();
    if unsafe { libc::dup2(2, 1) } < 0 {
        return Err(io::Error::last_os_error().into());
    }
    let mut terminal = Terminal {
        master,
        screen: Screen::new(),
        reports: super::reports::Reports::new(child.id()),
        size: Size(COLS, ROWS),
        clients: Vec::new(),
        seq: 0,
        input: VecDeque::new(),
        key: session.key(),
        hello: response(HELLO, 0, &info),
        session,
        agent_link,
    };
    let result = terminal.relay(&registration.listener, &mut child);
    if !matches!(result, Ok(None)) && child.try_wait()?.is_none() {
        // The unreaped session leader still owns this pid. Kill its group
        // and any separate foreground job before closing the controlling PTY.
        // Closing the master alone leaves programs that ignore SIGHUP alive.
        let shell = child.id() as libc::pid_t;
        if let Some(group) = crate::pty_proxy::foreground_group(terminal.master.as_raw_fd()) {
            if group != shell && unsafe { libc::getsid(group) } == shell {
                unsafe {
                    libc::kill(-group, libc::SIGKILL);
                }
            }
        }
        unsafe {
            libc::kill(-shell, libc::SIGKILL);
        }
        let _ = child.kill();
    }
    terminal.recover_viewers(true);
    drop(terminal.master);
    let status = child.wait()?;
    let code = status
        .code()
        .unwrap_or_else(|| 128 + status.signal().unwrap_or(0));
    let stop = result?;
    if let Some(link) = &terminal.agent_link {
        let _ = point_agent(link, None);
    }
    drop(registration);
    let exit = response(EXIT, terminal.seq + 1, &code.to_be_bytes());
    let mut clients: Vec<_> = terminal
        .clients
        .into_iter()
        .enumerate()
        .filter_map(|(i, mut client)| {
            if client.closed || (client.size.is_none() && stop != Some(i)) {
                return None;
            }
            client.output.extend(&exit);
            Some(client)
        })
        .collect();
    // A renderer may pause the pipe for up to two seconds. Give it time to
    // receive its final snapshot and EXIT, without delaying another viewer
    // (especially a stop acknowledgement) or waiting once per stalled client.
    let start = Instant::now();
    while !clients.is_empty() {
        let grace = if clients.iter().any(|c| c.recoverable) {
            Duration::from_secs(3)
        } else {
            Duration::from_millis(100)
        };
        let Some(remaining) = grace.checked_sub(start.elapsed()) else {
            break;
        };
        let mut fds: Vec<_> = clients
            .iter()
            .map(|client| libc::pollfd {
                fd: client.socket.as_raw_fd(),
                events: libc::POLLOUT,
                revents: 0,
            })
            .collect();
        let ready =
            unsafe { libc::poll(fds.as_mut_ptr(), fds.len() as _, remaining.as_millis() as _) };
        if ready <= 0 {
            if ready < 0 && io::Error::last_os_error().kind() == io::ErrorKind::Interrupted {
                continue;
            }
            break;
        }
        for (client, fd) in clients.iter_mut().zip(fds) {
            if fd.revents != 0
                && (fd.revents & libc::POLLOUT == 0
                    || flush(&mut client.socket, &mut client.output).is_err())
            {
                client.closed = true;
            }
        }
        clients.retain(|client| !client.closed && !client.output.is_empty());
    }
    Ok(())
}
