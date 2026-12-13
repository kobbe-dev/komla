pub const COLS: u16 = 80;
pub const ROWS: u16 = 24;

// avt omits mouse, focus and paste modes. Parse mode changes across PTY reads
// without mistaking text in an OSC for an instruction to enable paste.
#[derive(Default)]
struct Modes {
    mouse: Option<u16>,
    encoding: Option<u16>,
    focus: bool,
    paste: bool,
    query: Option<Query>,
}

enum Query {
    Cursor,
    Status,
    Attributes,
    Secondary,
}

impl vte::Perform for Modes {
    fn terminated(&self) -> bool {
        self.query.is_some()
    }

    fn csi_dispatch(&mut self, params: &vte::Params, prefix: &[u8], ignore: bool, action: char) {
        if ignore {
            return;
        }
        self.query = match (prefix, action, params.iter().next()) {
            (b"", 'n', Some([6])) => Some(Query::Cursor),
            (b"", 'n', Some([5])) => Some(Query::Status),
            (b"", 'c', Some([0])) => Some(Query::Attributes),
            (b">", 'c', Some([0])) => Some(Query::Secondary),
            _ => None,
        };
        if prefix == b"!" && action == 'p' {
            // xterm's soft reset leaves the mouse service alone.
            self.focus = false;
            self.paste = false;
        }
        if prefix == b"?" && matches!(action, 'h' | 'l') {
            let enabled = action == 'h';
            for param in params {
                // xterm selects one protocol and one encoding. Resetting any
                // member of either group clears that group.
                match *param {
                    [mode @ (9 | 1000 | 1002 | 1003)] => self.mouse = enabled.then_some(mode),
                    [mode @ (1006 | 1016)] => self.encoding = enabled.then_some(mode),
                    [1004] => self.focus = enabled,
                    [2004] => self.paste = enabled,
                    _ => {}
                }
            }
        }
    }

    fn esc_dispatch(&mut self, prefix: &[u8], ignore: bool, byte: u8) {
        if !ignore && prefix.is_empty() && byte == b'c' {
            *self = Self::default();
        }
    }
}

pub struct Screen {
    parser: vte::Parser,
    modes: Modes,
    vt: avt::Vt,
    pending: Vec<u8>,
}

impl Screen {
    pub fn new() -> Self {
        Self {
            parser: vte::Parser::new(),
            modes: Modes::default(),
            vt: avt::Vt::builder()
                .size(COLS.into(), ROWS.into())
                .scrollback_limit(500)
                .build(),
            pending: Vec::new(),
        }
    }

    // Stop at each query. A cursor movement later in this read must not
    // change the position reported to the program.
    pub fn feed(&mut self, mut data: &[u8]) -> Vec<u8> {
        let mut replies = Vec::new();
        while !data.is_empty() {
            let n = self.parser.advance_until_terminated(&mut self.modes, data);
            self.draw(&data[..n]);
            data = &data[n..];
            match self.modes.query.take() {
                Some(Query::Cursor) => {
                    let pos = self.vt.cursor();
                    replies.extend(
                        format!(
                            "\x1b[{};{}R",
                            pos.row + 1,
                            (pos.col + 1).min(self.vt.size().0)
                        )
                        .bytes(),
                    );
                }
                Some(Query::Attributes) => replies.extend(b"\x1b[?1;2c"),
                Some(Query::Secondary) => replies.extend(b"\x1b[>0;0;0c"),
                Some(Query::Status) => replies.extend(b"\x1b[0n"),
                None => (),
            }
        }
        replies
    }

    fn draw(&mut self, data: &[u8]) {
        self.pending.extend_from_slice(data);
        let mut consumed = 0;
        for chunk in self.pending.utf8_chunks() {
            self.vt.feed_str(chunk.valid());
            consumed += chunk.valid().len();
            if !chunk.invalid().is_empty() {
                if std::str::from_utf8(chunk.invalid())
                    .unwrap_err()
                    .error_len()
                    .is_none()
                    && consumed + chunk.invalid().len() == self.pending.len()
                {
                    break;
                }
                self.vt.feed_str("\u{fffd}");
                consumed += chunk.invalid().len();
            }
        }
        self.pending.drain(..consumed);
    }

    pub fn resize(&mut self, cols: u16, rows: u16) {
        self.vt.resize(cols.into(), rows.into());
    }

    pub fn snapshot(&self) -> Vec<u8> {
        // avt dumps the visible buffers and the state of its escape parser.
        // Push earlier lines into the fresh client's history before drawing.
        let mut out = String::new();
        let rows = self.vt.size().1;
        let history = self.vt.lines().count().saturating_sub(rows);
        for line in self.vt.lines().take(history) {
            out.push_str(line.text().trim_end());
            out.push_str("\r\n");
        }
        if history > 0 {
            out.push_str(&"\n".repeat(rows - 1));
            out.push_str("\x1b[H");
        }
        // Restore before the dump, which can end inside an escape sequence.
        for mode in [
            self.modes.mouse,
            self.modes.encoding,
            self.modes.focus.then_some(1004),
            self.modes.paste.then_some(2004),
        ]
        .into_iter()
        .flatten()
        {
            out.push_str(&format!("\x1b[?{mode}h"));
        }
        out.push_str(&self.vt.dump().replace('\u{9b}', "\x1b["));
        let mut data = out.into_bytes();
        data.extend_from_slice(&self.pending);
        data
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn replies_in_stream_order_across_reads() {
        let mut screen = Screen::new();
        assert!(screen.feed(b"abc\x1b[").is_empty());
        assert_eq!(
            screen.feed(b"6n\r\n\x1b[6n\x1b[5n\x1b[c\x1b[>c"),
            b"\x1b[1;4R\x1b[2;1R\x1b[0n\x1b[?1;2c\x1b[>0;0;0c"
        );
    }

    #[test]
    fn restores_mouse_tracking_and_encoding_for_full_screen_programs() {
        let mut screen = Screen::new();
        screen.feed(b"\x1b[?1049h\x1b[?100");
        screen.feed(b"2;1006;1004;2004h");
        let snapshot = String::from_utf8(screen.snapshot()).unwrap();
        for mode in [1002, 1006, 1004, 2004] {
            assert!(
                snapshot.contains(&format!("\x1b[?{mode}h")),
                "missing {mode}"
            );
        }
        screen.feed(b"\x1b[?1003;1016h\x1b[!p");
        let snapshot = String::from_utf8(screen.snapshot()).unwrap();
        assert!(snapshot.contains("\x1b[?1003h"));
        assert!(snapshot.contains("\x1b[?1016h"));
        for mode in [1002, 1006, 1004, 2004] {
            assert!(!snapshot.contains(&format!("\x1b[?{mode}h")));
        }
        screen.feed(b"\x1b[?1003;1016l");
        let snapshot = String::from_utf8(screen.snapshot()).unwrap();
        assert!(!snapshot.contains("\x1b[?1003h"));
        assert!(!snapshot.contains("\x1b[?1016h"));
        screen.feed(b"\x1b[?1000;1006;1004;2004h\x1bc");
        assert_eq!(screen.snapshot(), Screen::new().snapshot());
    }
}
