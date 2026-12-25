use super::{protocol::*, registry, DesktopRoute, Session};
use std::collections::VecDeque;
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::fs::{FileTypeExt, MetadataExt, OpenOptionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::os::unix::process::CommandExt;
use std::os::unix::process::ExitStatusExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::time::{Duration, Instant};

use super::screen::{Screen, COLS, ROWS};

struct AgentLinks {
    terminal: std::path::PathBuf,
    shared: std::path::PathBuf,
}

impl AgentLinks {
    // The registered provider may differ from the active desktop after failover.
    fn clear_locked(&self) -> io::Result<()> {
        let previous = std::fs::read_link(&self.terminal).ok();
        point_agent(&self.terminal, None)?;
        refresh_shared_agent_locked(&self.shared, previous.as_deref().and_then(Path::to_str));
        Ok(())
    }
}

fn spawn(
    args: &[String],
    agent_links: Option<&AgentLinks>,
    wait_for_agent: bool,
) -> io::Result<(File, Child)> {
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
    // forwarding from a Desktop start, wait for the viewer's live socket before
    // running login files or a command such as git fetch. Never interpolate a
    // command into the gate. Offline-started workspaces skip the gate so they
    // start immediately and pick up the shared link as soon as a Desktop attaches.
    let mut cmd = match (agent_links, wait_for_agent) {
        (Some(links), true) => {
            let mut shell = Command::new("/bin/sh");
            shell
                .env("SSH_AUTH_SOCK", &links.shared)
                .args([
                    "-c",
                    r#"
          wait_sock=$1
          shift
          i=0
          while [ ! -S "$wait_sock" ] && [ "$i" -lt 200 ]; do
            sleep 0.05
            i=$((i + 1))
          done
          exec "$@"
        "#,
                    "komla",
                ])
                .arg(&links.terminal)
                .args(args);
            shell
        }
        (Some(links), false) => {
            let mut program = Command::new(&args[0]);
            program.env("SSH_AUTH_SOCK", &links.shared).args(&args[1..]);
            program
        }
        (None, _) => {
            let mut program = Command::new(&args[0]);
            program.args(&args[1..]);
            program
        }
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
    passive: bool,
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
            passive: false,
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
    agent_links: Option<AgentLinks>,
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
        if let Some(links) = &self.agent_links {
            let _lock = lock_shared_agent(&links.shared);
            if let Some(socket) = route.agent.as_deref() {
                // Update the shared link first so a shell waiting on
                // `links.terminal` never wakes before `SSH_AUTH_SOCK` is ready.
                point_agent(&links.shared, Some(socket))?;
                point_agent(&links.terminal, Some(socket))?;
            } else {
                links.clear_locked()?;
            }
        }
        self.session.installation.clone_from(&route.installation);
        self.session.route = Some(route.clone());
        self.hello = response(HELLO, 0, &serde_json::to_vec(&self.session)?);
        Ok(())
    }

    fn clear_detached_provider(&self) {
        let Some(links) = &self.agent_links else {
            return;
        };
        let Ok(provider) = std::fs::read_link(&links.terminal) else {
            return;
        };
        if !self.clients.iter().any(|c| {
            c.route
                .as_ref()
                .and_then(|r| r.agent.as_deref())
                .map(Path::new)
                == Some(&provider)
        }) {
            let _lock = lock_shared_agent(&links.shared);
            let _ = links.clear_locked();
        }
    }

    fn repair_missing_agent(&self) {
        let Some(links) = &self.agent_links else {
            return;
        };
        if self
            .session
            .route
            .as_ref()
            .and_then(|r| r.agent.as_ref())
            .is_none()
            || !matches!(links.shared.try_exists(), Ok(false))
        {
            return;
        }
        // Only the active viewer is registered. An older viewer can still
        // supply a socket without taking over the desktop notification route.
        let _lock = lock_shared_agent(&links.shared);
        if links.shared.exists() {
            return;
        }
        let Some(socket) = self
            .clients
            .iter()
            .rev()
            .filter(|c| c.size.is_some() && !c.hung_up)
            .filter_map(|c| c.route.as_ref()?.agent.as_deref())
            .find(|socket| is_live_agent_socket(Path::new(socket)))
        else {
            return;
        };
        if point_agent(&links.terminal, Some(socket)).is_ok() {
            let _ = point_agent(&links.shared, Some(socket));
        }
    }

    fn on_active_viewer_disconnected(&mut self) {
        if self
            .clients
            .iter()
            .any(|c| c.size.is_some() && c.route == self.session.route)
        {
            return;
        }
        if let Some(next) = self
            .clients
            .iter()
            .rposition(|c| c.size.is_some() && c.route.as_ref().is_some_and(|r| r.agent.is_some()))
            .or_else(|| {
                self.clients
                    .iter()
                    .rposition(|c| c.size.is_some() && c.route.is_some())
            })
        {
            let _ = self.activate(next);
            return;
        }
        if let Some(route) = &mut self.session.route {
            route.agent = None;
            if let Ok(info) = serde_json::to_vec(&self.session) {
                self.hello = response(HELLO, 0, &info);
            }
        }
        if let Some(links) = &self.agent_links {
            let _lock = lock_shared_agent(&links.shared);
            let _ = links.clear_locked();
        }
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
            let desktop_route = if !route.is_empty() {
                let Ok(mut desktop) = serde_json::from_slice::<DesktopRoute>(route) else {
                    return Action::Close;
                };
                if kind != ATTACH_RECOVERABLE {
                    return Action::Close;
                }
                // A nested viewer may inherit our stable link or another
                // terminal's link. Resolve it to the underlying socket now,
                // before another viewer takes over.
                if let Some(links) = &self.agent_links {
                    desktop.agent = resolve_viewer_agent(desktop.agent.take(), links);
                }
                Some(desktop)
            } else {
                None
            };
            let Some(size) = Size::from_bytes(size) else {
                return Action::Close;
            };
            // Warming another desktop must leave a live viewer's dimensions and
            // routing alone. Its first input will activate it with its own size.
            let passive = desktop_route.as_ref().is_some_and(|route| route.background);
            let keep_route = passive && self.clients.iter().any(|client| client.size.is_some());
            if !matches!(kind, ATTACH | ATTACH_RECOVERABLE)
                || self.clients.iter().filter(|c| c.size.is_some()).count() >= MAX_VIEWERS
                || (!passive && !self.resize(size))
            {
                return Action::Close;
            }
            // The poll loop is the only writer. No output or resize can slip
            // between capturing the snapshot and registering this subscriber.
            let Some(frame) = self.snapshot(SNAPSHOT, false) else {
                return Action::Close;
            };
            self.clients[i].route = desktop_route;
            if !keep_route && self.activate(i).is_err() {
                return Action::Close;
            }
            let client = &mut self.clients[i];
            client.output.extend(frame);
            // Snapshots have their own MAX_RESPONSE bound, separate from live output.
            client.snapshot_pending = client.output.len();
            client.status_revision = self.reports.revision;
            client.recoverable = kind == ATTACH_RECOVERABLE;
            client.passive = passive;
            client.size = Some(size);
            return Action::Continue;
        };
        match kind {
            INPUT if !body.is_empty() && self.input.len() + body.len() <= MAX_INPUT => {
                if self.activate(i).is_err() || !self.resize(last_size) {
                    return Action::Close;
                }
                self.clients[i].passive = false;
                self.input.extend(body);
            }
            RESIZE => {
                let Some(size) = Size::from_bytes(body) else {
                    return Action::Close;
                };
                if !self.clients[i].passive && !self.resize(size) {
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
        let detached = !self.clients.iter().any(|c| {
            c.size.is_some() && !c.passive && !c.closed && !c.hung_up && !c.needs_snapshot
        });
        let replies = self.screen.feed(data, detached);
        if self.input.len() + replies.len() <= MAX_INPUT {
            self.input.extend(replies);
        }
    }

    fn relay(&mut self, listener: &UnixListener, child: &mut Child) -> io::Result<Option<usize>> {
        let mut buf = [0; 16384];
        let mut eof = false;
        let mut wait_for_viewer = std::env::var_os("KOMLA_WAIT_FOR_VIEWER").is_some();
        let mut last_agent_check = Instant::now();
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
            // sshd can unlink a forwarded socket before the viewer disconnects.
            // Only probe connections under the lock when the shared path is gone.
            if last_agent_check.elapsed() >= Duration::from_secs(2) {
                last_agent_check = Instant::now();
                self.repair_missing_agent();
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
            self.reports
                .schedules
                .tick(self.master.as_raw_fd(), self.input.is_empty() && !eof);
            self.recover_viewers(false);
            let mut lost_active_route = false;
            let mut lost_provider = false;
            self.clients.retain(|c| {
                if c.closed
                    && c.size.is_some()
                    && c.route.is_some()
                    && c.route == self.session.route
                {
                    lost_active_route = true;
                }
                if c.closed && c.route.as_ref().is_some_and(|r| r.agent.is_some()) {
                    lost_provider = true;
                }
                !c.closed
            });
            // Switch active viewers atomically before retiring a detached backup.
            if lost_active_route {
                self.on_active_viewer_disconnected();
            }
            if lost_provider {
                self.clear_detached_provider();
            }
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

fn lock_shared_agent(shared: &Path) -> Option<File> {
    let lock = File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(shared.with_file_name(".ssh-agent.lock"))
        .ok()?;
    loop {
        if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX) } == 0 {
            return Some(lock);
        }
        if io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
            return None;
        }
    }
}

fn path_in_dir(path: &Path, dir: &Path) -> bool {
    if path.starts_with(dir) {
        return true;
    }
    path.parent()
        .and_then(|parent| std::fs::canonicalize(parent).ok())
        .is_some_and(|parent| parent == dir || parent.starts_with(dir))
}

fn resolve_viewer_agent(raw: Option<String>, links: &AgentLinks) -> Option<String> {
    let mut path = PathBuf::from(raw?);
    if !path.is_absolute() {
        return None;
    }
    let pty_dir = links.shared.parent()?;
    for _ in 0..8 {
        if !path_in_dir(&path, pty_dir) {
            return path.into_os_string().into_string().ok();
        }
        let target = std::fs::read_link(&path).ok()?;
        path = if target.is_absolute() {
            target
        } else {
            path.parent()?.join(target)
        };
    }
    None
}

pub(super) fn point_agent(link: &Path, socket: Option<&str>) -> io::Result<()> {
    match link.symlink_metadata() {
        Ok(meta) if !meta.file_type().is_symlink() => {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "refusing to overwrite non-symlink agent path",
            ));
        }
        _ => {}
    }
    if let Some(socket) = socket {
        let target = Path::new(socket);
        if !target.is_absolute() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "agent socket path must be absolute",
            ));
        }
        if target == link {
            return Ok(());
        }
        let staging = link.with_extension(std::process::id().to_string());
        if let Err(e) = std::fs::remove_file(&staging) {
            if e.kind() != io::ErrorKind::NotFound {
                return Err(e);
            }
        }
        std::os::unix::fs::symlink(socket, &staging)?;
        std::fs::rename(&staging, link).inspect_err(|_| {
            let _ = std::fs::remove_file(&staging);
        })?;
    } else if let Err(e) = std::fs::remove_file(link) {
        if e.kind() != io::ErrorKind::NotFound {
            return Err(e);
        }
    }
    Ok(())
}

fn is_live_agent_socket(path: &Path) -> bool {
    if !path.is_absolute() {
        return false;
    }
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.file_type().is_socket() || meta.uid() != unsafe { libc::geteuid() } {
        return false;
    }
    let bytes = path.as_os_str().as_encoded_bytes();
    let mut addr: libc::sockaddr_un = unsafe { std::mem::zeroed() };
    if bytes.is_empty() || bytes.len() >= addr.sun_path.len() || bytes.contains(&0) {
        return false;
    }
    addr.sun_family = libc::AF_UNIX as libc::sa_family_t;
    for (dst, &src) in addr.sun_path.iter_mut().zip(bytes.iter()) {
        *dst = src as libc::c_char;
    }
    let raw_fd = unsafe { libc::socket(libc::AF_UNIX, libc::SOCK_STREAM, 0) };
    if raw_fd < 0 {
        return false;
    }
    let fd = unsafe { OwnedFd::from_raw_fd(raw_fd) };
    unsafe {
        let flags = libc::fcntl(fd.as_raw_fd(), libc::F_GETFD);
        if flags >= 0 {
            libc::fcntl(fd.as_raw_fd(), libc::F_SETFD, flags | libc::FD_CLOEXEC);
        }
        let status = libc::fcntl(fd.as_raw_fd(), libc::F_GETFL);
        if status < 0 || libc::fcntl(fd.as_raw_fd(), libc::F_SETFL, status | libc::O_NONBLOCK) < 0 {
            return false;
        }
    }
    let len = std::mem::size_of::<libc::sockaddr_un>() as libc::socklen_t;
    let rc = unsafe {
        libc::connect(
            fd.as_raw_fd(),
            (&raw const addr).cast::<libc::sockaddr>(),
            len,
        )
    };
    if rc == 0 {
        let stream = UnixStream::from(fd);
        return registry::same_user(&stream);
    }
    matches!(
        io::Error::last_os_error().raw_os_error(),
        Some(libc::EINPROGRESS | libc::EAGAIN)
    )
}

/// Keeps the host-wide shared agent link pointing at a live forwarded agent
/// socket from any remaining terminal, or removes it when none remain.
/// Caller must hold `lock_shared_agent(shared)`.
fn refresh_shared_agent_locked(shared: &Path, stale_target: Option<&str>) {
    let stale = stale_target.map(Path::new);
    if let Ok(current) = std::fs::read_link(shared) {
        if Some(current.as_path()) != stale && is_live_agent_socket(&current) {
            return;
        }
    }
    let Some(dir) = shared.parent() else {
        return;
    };
    let mut best: Option<(std::time::SystemTime, String)> = None;
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("agent") {
                continue;
            }
            let Ok(target) = std::fs::read_link(&path) else {
                continue;
            };
            if !is_live_agent_socket(&target) {
                continue;
            }
            let Some(target_str) = target.to_str() else {
                continue;
            };
            let mtime = path
                .symlink_metadata()
                .and_then(|m| m.modified())
                .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
            if best
                .as_ref()
                .is_none_or(|(best_time, _)| mtime >= *best_time)
            {
                best = Some((mtime, target_str.to_owned()));
            }
        }
    }
    let _ = point_agent(shared, best.as_ref().map(|(_, s)| s.as_str()));
}

pub fn serve(id: &str, args: &[String]) -> anyhow::Result<()> {
    let registration = registry::bind(id)?;
    // Keep this path short even when the workspace lives under a long home path.
    // The containing directory is private and the owner lock excludes other runs.
    let (agent_links, wait_for_agent) = match std::env::var("KOMLA_FORWARD_AGENT").ok().as_deref() {
        Some("deferred") => {
            let terminal = registry::path(id)?.with_extension("agent");
            point_agent(&terminal, None)?;
            let shared = registry::shared_agent_path()?;
            (Some(AgentLinks { terminal, shared }), false)
        }
        Some(value)
            if !value.is_empty()
                && std::env::var_os("SSH_AUTH_SOCK").is_some_and(|s| !s.is_empty()) =>
        {
            let terminal = registry::path(id)?.with_extension("agent");
            point_agent(&terminal, None)?;
            let shared = registry::shared_agent_path()?;
            (Some(AgentLinks { terminal, shared }), true)
        }
        _ => (None, false),
    };
    let (master, mut child) = spawn(args, agent_links.as_ref(), wait_for_agent)?;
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
        agent_links,
    };
    terminal.reports.schedules = crate::reminders::Scheduler::open(id);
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
    if let Some(links) = &terminal.agent_links {
        let _lock = lock_shared_agent(&links.shared);
        let _ = links.clear_locked();
    }
    let stop = result?;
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
