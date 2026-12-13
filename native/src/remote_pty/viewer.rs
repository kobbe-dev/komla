//! A local attachment to the same owner the desktop reaches over SSH.
//! Only socket shutdown (never STOP) belongs to this viewer's lifetime.
use std::io::{self, Cursor, Read};
use std::net::Shutdown;
use std::os::unix::net::UnixStream;
use std::time::Duration;

use super::protocol::*;

pub(crate) struct Viewer(UnixStream);
pub(crate) struct Reader {
    socket: UnixStream,
    sequence: u64,
    pending: Cursor<Vec<u8>>,
}

fn size(cols: u16, rows: u16) -> Size {
    Size(cols.clamp(2, 400), rows.clamp(2, 200))
}
impl Viewer {
    pub(crate) fn attach(id: &str, cols: u16, rows: u16) -> anyhow::Result<(Self, Reader)> {
        let (mut socket, session) = super::connect(id)?;
        socket.set_write_timeout(Some(Duration::from_secs(2)))?;
        let first = super::subscribe(&mut socket, &session, size(cols, rows), false)?;
        let reader = Reader {
            socket: socket.try_clone()?,
            sequence: sequence(&first),
            pending: Cursor::new(first[13..].to_vec()),
        };
        Ok((Self(socket), reader))
    }
    pub(crate) fn input(&mut self, data: &[u8]) -> io::Result<()> {
        for chunk in data.chunks(MAX_REQUEST - 1) {
            self.send(INPUT, chunk)?;
        }
        Ok(())
    }
    pub(crate) fn resize(&mut self, cols: u16, rows: u16) -> io::Result<()> {
        self.send(RESIZE, &size(cols, rows).bytes())
    }
    fn send(&mut self, kind: u8, payload: &[u8]) -> io::Result<()> {
        let result = request(&mut self.0, kind, payload);
        if result.is_err() {
            let _ = self.0.shutdown(Shutdown::Both);
        }
        result
    }
}
impl Drop for Viewer {
    fn drop(&mut self) {
        let _ = self.0.shutdown(Shutdown::Both);
    }
}

fn sequence(frame: &[u8]) -> u64 {
    u64::from_be_bytes(frame[1..9].try_into().expect("validated response header"))
}

impl Read for Reader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        loop {
            let n = self.pending.read(buf)?;
            if n > 0 || buf.is_empty() {
                return Ok(n);
            }
            let frame = read_response(&mut self.socket).map_err(io::Error::other)?;
            if self.sequence.checked_add(1) != Some(sequence(&frame)) {
                return Err(io::Error::other("missing native terminal output"));
            }
            self.sequence = sequence(&frame);
            match frame[0] {
                OUTPUT => {
                    self.pending = Cursor::new(frame);
                    self.pending.set_position(9);
                }
                SIZE if frame.len() == 13 => continue,
                EXIT if frame.len() == 13 => return Ok(0),
                _ => return Err(io::Error::other("invalid native terminal event")),
            }
        }
    }
}
