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
    PrivateMode(u16),
    Switch(bool),
    SoftReset,
    Reset,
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
            (b"?$", 'p', Some([mode])) => Some(Query::PrivateMode(*mode)),
            _ => None,
        };
        if prefix == b"!" && action == 'p' {
            self.query = Some(Query::SoftReset);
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
                    [47 | 1047 | 1049] => self.query = Some(Query::Switch(enabled)),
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
            self.query = Some(Query::Reset);
        }
    }
}

pub struct Screen {
    graphics: super::graphics::Graphics,
    parser: vte::Parser,
    modes: Modes,
    vt: avt::Vt,
    pending: Vec<u8>,
    hidden_cols: Option<usize>,
}

impl Screen {
    pub fn new() -> Self {
        Self {
            graphics: Default::default(),
            parser: vte::Parser::new(),
            modes: Modes::default(),
            vt: avt::Vt::builder()
                .size(COLS.into(), ROWS.into())
                .scrollback_limit(2000)
                .build(),
            pending: Vec::new(),
            hidden_cols: None,
        }
    }

    // Stop at each query. A cursor movement later in this read must not
    // change the position reported to the program.
    pub fn feed(&mut self, mut data: &[u8], detached: bool) -> Vec<u8> {
        let mut replies = Vec::new();
        while !data.is_empty() {
            let n = self.parser.advance_until_terminated(&mut self.modes, data);
            self.graphics.feed(&data[..n], self.hidden_cols.is_some());
            if let Some(Query::Switch(enter)) = self.modes.query {
                if enter != self.hidden_cols.is_some() {
                    self.graphics.switch();
                }
            }
            // avt reflows the hidden primary buffer only on returning to
            // it. Switch back at its original width before a large shrink.
            let (cols, rows) = self.vt.size();
            if let Some(Query::Switch(false)) = self.modes.query {
                if let Some(old) = self.hidden_cols.take().filter(|old| *old > cols * 2) {
                    self.draw(&data[..n - 1]);
                    self.vt.resize(old, rows);
                    self.draw(&data[n - 1..n]);
                    self.resize(cols as u16, rows as u16);
                } else {
                    self.draw(&data[..n]);
                }
            } else {
                self.draw(&data[..n]);
            }
            data = &data[n..];
            match self.modes.query.take() {
                Some(Query::Switch(true)) => {
                    self.hidden_cols.get_or_insert(cols);
                }
                Some(Query::Reset) => {
                    self.graphics = Default::default();
                    self.hidden_cols = None;
                }
                // avt leaves application cursor keys enabled on DECSTR.
                Some(Query::SoftReset) => {
                    self.vt.feed_str("\x1b[?1l");
                }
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
                // Attached xterm already answers DECRQM. Only take over
                // when no viewer is present.
                Some(Query::PrivateMode(mode)) if detached => {
                    let enabled = match mode {
                        1 => Some(self.vt.cursor_key_app_mode()),
                        25 => Some(self.vt.cursor().visible),
                        9 | 1000 | 1002 | 1003 => Some(self.modes.mouse == Some(mode)),
                        1006 | 1016 => Some(self.modes.encoding == Some(mode)),
                        1004 => Some(self.modes.focus),
                        2004 => Some(self.modes.paste),
                        _ => None,
                    };
                    let status = match enabled {
                        Some(true) => 1,
                        Some(false) => 2,
                        None => 0,
                    };
                    replies.extend(format!("\x1b[?{mode};{status}$y").bytes());
                }
                _ => (),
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
        // Each split row in avt retains its original allocation until GC.
        // Halve in stages so a 400 -> 2 resize never holds 200 copies.
        while self.vt.size().0 > usize::from(cols) * 2 {
            self.vt.resize(
                self.vt.size().0.div_ceil(2),
                self.vt.size().1.max(rows.into()),
            );
        }
        self.vt.resize(cols.into(), rows.into());
    }

    pub fn snapshot(&self) -> Vec<u8> {
        // avt dumps the visible buffers and the state of its escape parser.
        // Push earlier lines into the fresh client's history before drawing.
        let mut out = super::history::replay(&self.vt);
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
        let alternate = self.hidden_cols.is_some();
        let graphics = self.graphics.replay(alternate);
        let dump = xterm_dump(&self.vt.dump());
        // Pictures are buffer-local. Install them after avt switches to
        // the alternate buffer, and before its possibly incomplete suffix.
        const ENTER: &str = "\x1b[?1047h";
        if alternate {
            if let Some((normal, alt)) = dump.split_once(ENTER) {
                out.push_str(normal);
                out.push_str(ENTER);
                out.push_str(&graphics);
                out.push_str(alt);
            } else {
                out.push_str(&dump);
            }
        } else {
            out.push_str(&graphics);
            out.push_str(&dump);
        }
        let mut data = out.into_bytes();
        data.extend_from_slice(&self.pending);
        data
    }
}

// avt emits RGB with five colon-separated fields. xterm expects an
// additional color-space field in that form, so use the semicolon form
// for complete SGR commands only. Kitty stores the image ID in foreground RGB.
fn xterm_dump(dump: &str) -> String {
    let normalized = dump.replace('\u{9b}', "\x1b[");
    let mut parts = normalized.split("\x1b[");
    let mut out = String::from(parts.next().unwrap());
    for part in parts {
        out.push_str("\x1b[");
        let end = part
            .bytes()
            .take_while(|b| b.is_ascii_digit() || matches!(b, b';' | b':'))
            .count();
        let params = &part[..end];
        if part.as_bytes().get(end) == Some(&b'm') && params.contains(":2:") {
            out.push_str(&params.replace(':', ";"));
            out.push_str(&part[end..]);
        } else {
            out.push_str(part);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn replies_in_stream_order_across_reads() {
        let mut screen = Screen::new();
        assert!(screen.feed(b"abc\x1b[", true).is_empty());
        assert_eq!(
            screen.feed(b"6n\r\n\x1b[6n\x1b[5n\x1b[c\x1b[>c", true),
            b"\x1b[1;4R\x1b[2;1R\x1b[0n\x1b[?1;2c\x1b[>0;0;0c"
        );
    }

    #[test]
    fn private_mode_queries_only_get_owner_replies_while_detached() {
        let mut screen = Screen::new();
        assert!(screen
            .feed(b"\x1b[?1002;1006;2004h\x1b[?100", true)
            .is_empty());
        assert_eq!(
            screen.feed(b"2$p\x1b[?1006$p\x1b[?2004l\x1b[?2004$p\x1b[?9999$p", true),
            b"\x1b[?1002;1$y\x1b[?1006;1$y\x1b[?2004;2$y\x1b[?9999;0$y"
        );
        assert!(screen.feed(b"\x1b[?1002$p", false).is_empty());
    }

    #[test]
    fn cursor_keys_reset_on_decstr() {
        let mut screen = Screen::new();
        assert_eq!(
            screen.feed(b"\x1b[?1h\x1b[!p\x1b[?1$p", true),
            b"\x1b[?1;2$y"
        );
    }

    #[test]
    fn reflows_a_wide_primary_buffer_even_when_resized_in_alternate() {
        let mut screen = Screen::new();
        screen.resize(400, 24);
        screen.feed(&b"abcdefgh".repeat(200), true);
        screen.feed(b"\x1b[?1049h", true);
        screen.resize(2, 24);
        screen.feed(b"\x1b[?1049l", true);
        assert_eq!(screen.vt.size(), (2, 24));
        assert!(screen.snapshot().windows(8).any(|s| s == b"abcdefgh"));
    }

    #[test]
    fn restores_mouse_tracking_and_encoding_for_full_screen_programs() {
        let mut screen = Screen::new();
        screen.feed(b"\x1b[?1049h\x1b[?100", true);
        screen.feed(b"2;1006;1004;2004h", true);
        let snapshot = String::from_utf8(screen.snapshot()).unwrap();
        for mode in [1002, 1006, 1004, 2004] {
            assert!(
                snapshot.contains(&format!("\x1b[?{mode}h")),
                "missing {mode}"
            );
        }
        screen.feed(b"\x1b[?1003;1016h\x1b[!p", true);
        let snapshot = String::from_utf8(screen.snapshot()).unwrap();
        assert!(snapshot.contains("\x1b[?1003h"));
        assert!(snapshot.contains("\x1b[?1016h"));
        for mode in [1002, 1006, 1004, 2004] {
            assert!(!snapshot.contains(&format!("\x1b[?{mode}h")));
        }
        screen.feed(b"\x1b[?1003;1016l", true);
        let snapshot = String::from_utf8(screen.snapshot()).unwrap();
        assert!(!snapshot.contains("\x1b[?1003h"));
        assert!(!snapshot.contains("\x1b[?1016h"));
        screen.feed(b"\x1b[?1000;1006;1004;2004h\x1bc", true);
        assert_eq!(screen.snapshot(), Screen::new().snapshot());
    }
}
