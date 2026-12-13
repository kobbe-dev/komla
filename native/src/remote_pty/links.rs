//! avt cells have no hyperlink attribute. Lazily mirror the grid, using its
//! foreground solely for link IDs. Never interpret an application's colors as IDs.
use avt::{
    parser::{Function, Parser, SgrOps},
    terminal::Terminal,
    Color, Line, Vt,
};
use std::collections::VecDeque;

const CLOSE: &str = "\x1b]8;;\x1b\\";
const MAX_LINKS: usize = 256;

#[derive(Default)]
pub struct Links {
    grid: Option<Terminal>,
    parser: Parser,
    targets: VecDeque<(u32, String)>,
    next: u32,
    active: Option<u32>,
    style: Option<(SgrOps, SgrOps)>,
    primary: Vec<(char, Option<u32>)>,
}

impl Links {
    pub fn set(&mut self, uri: String, vt: &Vt) {
        self.active = None;
        self.style = None;
        if uri.is_empty() || uri.len() > 2048 || uri.chars().any(char::is_control) {
            return;
        }
        if self.grid.is_none() {
            self.grid = Some(Terminal::new(vt.size(), Some(2000)));
            self.feed(&vt.dump());
        }
        // Never reuse an evicted ID while an old cell could still hold it.
        if self.next >= 0xffffff {
            return;
        }
        self.next += 1;
        self.active = Some(self.next);
        // Parse the synthetic color once per span, even for long linked output.
        let id = self.next;
        let rgb = format!("\x1b[38;2;{};{};{}m", id >> 16, (id >> 8) & 255, id & 255);
        let style = |data: &str| {
            let mut parser = Parser::new();
            match data.chars().find_map(|ch| parser.feed(ch)) {
                Some(Function::Sgr(ops)) => ops,
                _ => unreachable!("internal SGR sequence"),
            }
        };
        self.style = Some((style(&rgb), style("\x1b[0m")));
        self.targets.push_back((self.next, uri));
        if self.targets.len() > MAX_LINKS {
            self.targets.pop_front();
        }
    }

    pub fn feed(&mut self, data: &str) {
        let Some(grid) = &mut self.grid else { return };
        for op in data.chars().filter_map(|ch| self.parser.feed(ch)) {
            if matches!(op, Function::Sgr(_)) {
                continue;
            }
            // Reset the pen after each print so erases and saved cursor
            // contexts cannot acquire a destination.
            if let (Some((color, reset)), Function::Print(_) | Function::Rep(_)) =
                (&self.style, &op)
            {
                grid.execute(Function::Sgr(color.clone()));
                grid.execute(op);
                grid.execute(Function::Sgr(reset.clone()));
            } else {
                grid.execute(op);
            }
        }
        grid.gc().for_each(drop);
        grid.changes();
    }

    pub fn resize(&mut self, cols: usize, rows: usize) {
        if let Some(grid) = &mut self.grid {
            grid.resize(cols, rows);
            grid.gc().for_each(drop);
        }
    }

    pub fn clear_history(&mut self) {
        if let Some(grid) = &mut self.grid {
            let mut fresh = Terminal::new(grid.size(), Some(2000));
            for op in grid.dump() {
                fresh.execute(op);
            }
            *grid = fresh;
        }
    }

    pub fn save_primary(&mut self) {
        if let Some(grid) = &self.grid {
            self.primary = grid.view().flat_map(tags).collect();
        }
    }

    fn target(&self, id: u32) -> Option<&str> {
        let start = self.targets.front()?.0;
        self.targets
            .get(id.checked_sub(start)? as usize)
            .map(|(_, uri)| uri.as_str())
    }

    pub fn history(&self) -> Vec<&Line> {
        self.grid
            .as_ref()
            .map(|g| {
                g.lines()
                    .take(g.lines().count().saturating_sub(g.size().1))
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn row(&self, data: &str, line: &Line) -> String {
        self.decorate(data, tags(line))
    }

    pub fn viewport(&self, dump: &str, alternate: bool) -> String {
        let Some(grid) = &self.grid else {
            return dump.into();
        };
        let cells = grid.view().flat_map(tags);
        let mut out = if alternate {
            if let Some((normal, alt)) = dump.split_once("\x1b[?1047h") {
                self.decorate(normal, self.primary.iter().copied())
                    + "\x1b[?1047h"
                    + &self.decorate(alt, cells)
            } else {
                dump.into()
            }
        } else {
            self.decorate(dump, cells)
        };
        if let Some(uri) = self.active.and_then(|id| self.target(id)) {
            // Resume an open span before a partial escape at the end of the dump.
            let mut parser = Parser::new();
            let mut last = 0;
            for (i, ch) in out.char_indices() {
                parser.feed(ch);
                if parser.state == avt::parser::State::Ground {
                    last = i + ch.len_utf8();
                }
            }
            out.insert_str(last, &format!("\x1b]8;komla=replay;{uri}\x1b\\"));
        }
        out
    }

    // avt dumps the grid in cell order, compressing long runs with REP.
    // Only decorate matching cells. Limit generated metadata even for a
    // hostile pattern of alternating one-character links.
    fn decorate(&self, data: &str, mut cells: impl Iterator<Item = (char, Option<u32>)>) -> String {
        let mut parser = Parser::new();
        let mut out = String::new();
        let mut active = None;
        let mut last = 0;
        let mut printed_end = 0;
        let mut preceding = None;
        let mut budget = 128 * 1024;
        for (i, ch) in data.char_indices() {
            match parser.feed(ch) {
                Some(Function::Print(c)) => {
                    preceding = Some(c);
                    printed_end = i + ch.len_utf8();
                    let Some((expected, id)) = cells.next() else {
                        break;
                    };
                    if expected != c {
                        return data.into();
                    }
                    if active != id {
                        out.push_str(&data[last..i]);
                        last = i;
                        if active.is_some() {
                            out.push_str(CLOSE);
                        }
                        active = None;
                        if let Some(uri) = id.and_then(|id| self.target(id)) {
                            if budget < uri.len() + 32 {
                                break;
                            }
                            budget -= uri.len() + 32;
                            out.push_str(&format!("\x1b]8;komla=replay;{uri}\x1b\\"));
                            active = id;
                        }
                    }
                }
                Some(Function::Rep(n)) => {
                    printed_end = i + ch.len_utf8();
                    // REP may span multiple destinations. Leave just this
                    // compressed run unlinked when it is ambiguous.
                    let mut mixed = false;
                    for _ in 0..n {
                        let Some((_, id)) = cells.next() else {
                            return data.into();
                        };
                        mixed |= id != active;
                    }
                    if mixed && active.is_some() {
                        let Some(start) = data[..i].rfind("\x1b[") else {
                            return data.into();
                        };
                        if start < last {
                            return data.into();
                        }
                        out.push_str(&data[last..start]);
                        out.push_str(CLOSE);
                        // OSC termination resets xterm's preceding character.
                        // Emit the ambiguous repeats literally after closing.
                        let Some(c) = preceding else {
                            return data.into();
                        };
                        out.extend(std::iter::repeat_n(c, usize::from(n)));
                        last = printed_end;
                        active = None;
                    }
                }
                _ => {}
            }
        }
        if active.is_some() {
            // Close immediately after the final printed cell, ahead of any
            // unfinished CSI or OSC in the parser suffix.
            let end = printed_end;
            out.push_str(&data[last..end]);
            out.push_str(CLOSE);
            last = end;
        }
        out.push_str(&data[last..]);
        out
    }
}

fn tags(line: &Line) -> impl Iterator<Item = (char, Option<u32>)> + '_ {
    line.cells()
        .iter()
        .filter(|cell| cell.width() != 0)
        .map(|cell| {
            let id = match cell.pen().foreground() {
                Some(Color::RGB(c)) => Some(u32::from_be_bytes([0, c.r, c.g, c.b])),
                _ => None,
            };
            (cell.char(), id)
        })
}

#[cfg(test)]
mod tests {
    use crate::remote_pty::screen::Screen;
    #[test]
    fn restores_only_live_cells_and_preserves_destinations_in_both_buffers() {
        let mut screen = Screen::new();
        let data = "\x1b]8;id=old;https://host/one;two\x1b\\label\x1b]8;;\x1b\\ plain\r\n";
        for byte in data.bytes() {
            screen.feed(&[byte], true);
        }
        screen.feed("\r\n".repeat(30).as_bytes(), true);
        screen.feed(
            b"\x1b[?1049h\x1b[H\x1b]8;;file:///tmp/file\x07label\x1b]8;;\x07",
            true,
        );
        let snap = String::from_utf8(screen.snapshot()).unwrap();
        assert!(
            snap.contains(
                "\x1b]8;komla=replay;https://host/one;two\x1b\\label\x1b]8;;\x1b\\ plain"
            ),
            "{snap:?}"
        );
        assert!(
            snap.contains("\x1b]8;komla=replay;file:///tmp/file\x1b\\label\x1b]8;;\x1b\\"),
            "{snap:?}"
        );
        screen.feed(b"\x1b[Hlabel", true);
        assert!(!String::from_utf8(screen.snapshot())
            .unwrap()
            .contains("file:///"));
        screen.feed(b"\x1bc", true);
        assert!(!String::from_utf8(screen.snapshot())
            .unwrap()
            .contains("https://"));
    }
}
