//! Interactive SSH client. The owner and any desktop viewers outlive this client.
use std::io::{self, Read, Write};
use std::mem::MaybeUninit;

use super::Viewer;

struct RawMode(libc::termios);
impl Drop for RawMode {
    fn drop(&mut self) {
        unsafe {
            libc::tcsetattr(0, libc::TCSANOW, &self.0);
        }
        let _ = io::stdout()
            .write_all(b"\x18\x1b]8;;\x1b\\\x1b[?1;9;1000;1002;1003;1004;1006;1016;2004l\x1b[?1047l\x1b[?6l\x1b[r\x1b[999;1H\x1b[0m\x1b[?25h\r\n");
    }
}

// Cancel only the final byte of a query answered by the owner. The
// parser follows split sequences without buffering arbitrary PTY output.
#[derive(Default)]
struct Queries(bool);

impl vte::Perform for Queries {
    fn terminated(&self) -> bool {
        self.0
    }
    fn csi_dispatch(&mut self, params: &vte::Params, prefix: &[u8], ignore: bool, action: char) {
        self.0 = !ignore
            && matches!(
                (prefix, action, params.iter().next()),
                (b"", 'n', Some([5 | 6])) | (b"" | b">", 'c', Some([0]))
            );
    }
}

fn suppress_replies(parser: &mut vte::Parser, mut data: &mut [u8]) {
    while !data.is_empty() {
        let mut queries = Queries::default();
        let n = parser.advance_until_terminated(&mut queries, data);
        if queries.0 {
            data[n - 1] = 0x18;
        }
        data = &mut data[n..];
    }
}

#[test]
fn suppresses_only_owner_queries_across_reads() {
    let mut parser = vte::Parser::new();
    suppress_replies(&mut parser, &mut b"\x1b[6".to_owned());
    let mut next = *b"n\x1b[>c\x1b[5n\x1b[1;2H";
    suppress_replies(&mut parser, &mut next);
    assert_eq!(&next, b"\x18\x1b[>\x18\x1b[5\x18\x1b[1;2H");
}

fn dimensions() -> io::Result<(u16, u16)> {
    let mut size = MaybeUninit::<libc::winsize>::uninit();
    unsafe {
        if libc::ioctl(0, libc::TIOCGWINSZ as _, size.as_mut_ptr()) < 0 {
            return Err(io::Error::last_os_error());
        }
        let size = size.assume_init();
        Ok((size.ws_col, size.ws_row))
    }
}

pub fn join(id: &str) -> anyhow::Result<()> {
    let mut size = dimensions()?;
    let (mut viewer, mut reader) = Viewer::attach(id, size.0, size.1)?;
    let _guard = unsafe {
        let mut original = MaybeUninit::uninit();
        if libc::tcgetattr(0, original.as_mut_ptr()) < 0 {
            return Err(io::Error::last_os_error().into());
        }
        let guard = RawMode(original.assume_init());
        let mut raw = guard.0;
        libc::cfmakeraw(&mut raw);
        if libc::tcsetattr(0, libc::TCSANOW, &raw) < 0 {
            return Err(io::Error::last_os_error().into());
        }
        guard
    };
    let output = std::thread::spawn(move || -> io::Result<()> {
        let mut parser = vte::Parser::new();
        // Scroll the caller's prompt into history without taking over
        // alternate-screen transitions that belong to the attached app.
        io::stdout().write_all(&vec![b'\n'; usize::from(size.1.min(200))])?;
        io::stdout().write_all(b"\x1b[0m\x1b[2J\x1b[H")?;
        let mut buf = [0; 16384];
        loop {
            let n = reader.read(&mut buf)?;
            if n == 0 {
                return Ok(());
            }
            suppress_replies(&mut parser, &mut buf[..n]);
            let mut out = io::stdout().lock();
            out.write_all(&buf[..n])?;
            out.flush()?;
        }
    });
    let mut buf = [0; 4096];
    let mut fd = libc::pollfd {
        fd: 0,
        events: libc::POLLIN,
        revents: 0,
    };
    while !output.is_finished() {
        let ready = unsafe { libc::poll(&mut fd, 1, 150) };
        if ready < 0 {
            let err = io::Error::last_os_error();
            if err.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return Err(err.into());
        }
        let current = dimensions()?;
        if current != size {
            viewer.resize(current.0, current.1)?;
            size = current;
        }
        if ready > 0 {
            let n = io::stdin().read(&mut buf)?;
            if n == 0 || buf[..n].contains(&0x1d) {
                break;
            } // Ctrl-]
            viewer.input(&buf[..n])?;
        }
    }
    let detached = !output.is_finished();
    drop(viewer);
    let result = output
        .join()
        .map_err(|_| io::Error::other("terminal output failed"))?;
    if !detached {
        result?;
    }
    Ok(())
}
