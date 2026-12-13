//! Rebuild only direct PNG uploads for virtual and cursor-anchored Kitty placements.
//! Never splice captured escape strings into a snapshot.
use base64::{engine::general_purpose::STANDARD, Engine};
use std::collections::VecDeque;
use std::fmt::Write;

const MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_IMAGES: usize = 32;
const CHUNK: usize = 4096;

#[derive(Default)]
pub struct Graphics {
    escaped: bool,
    command: Option<Vec<u8>>,
    upload: Option<Picture>,
    pictures: VecDeque<Picture>,
}

struct Picture {
    id: u32,
    alternate: bool,
    size: Option<(u16, u16)>,
    anchor: Option<(usize, usize)>,
    data: String,
}

impl Graphics {
    pub fn switch(&mut self) {
        self.upload = None;
        self.pictures.retain(|p| !p.alternate);
    }

    pub fn erase(&mut self, alternate: bool) {
        self.pictures
            .retain(|p| p.alternate != alternate || p.anchor.is_none());
    }

    pub fn scroll(&mut self, rows: usize, alternate: bool) {
        self.pictures.retain_mut(|p| {
            if p.alternate != alternate {
                return true;
            }
            if let Some((_, row)) = &mut p.anchor {
                if *row < rows {
                    return false;
                }
                *row -= rows;
            }
            true
        });
    }

    pub fn feed(&mut self, data: &[u8], alternate: bool, pos: (usize, usize)) {
        for &byte in data {
            if self.escaped {
                self.escaped = false;
                if let Some(body) = self.command.take() {
                    if byte == b'\\' {
                        if let Ok(command) = std::str::from_utf8(&body) {
                            self.apply(command, alternate, pos);
                        }
                    } else {
                        self.upload = None;
                    }
                }
                if byte == b'_' {
                    self.command = Some(Vec::new());
                    continue;
                }
            }
            if byte == 27 {
                self.escaped = true;
            } else if let Some(body) = &mut self.command {
                if body.len() < CHUNK + 258 && byte.is_ascii_graphic() {
                    body.push(byte);
                } else {
                    self.command = None;
                    self.upload = None;
                }
            }
        }
    }

    fn apply(&mut self, command: &str, alternate: bool, pos: (usize, usize)) {
        let Some(command) = command.strip_prefix('G') else {
            return;
        };
        let (header, chunk) = command.split_once(';').unwrap_or((command, ""));
        if header.len() > 256 {
            self.upload = None;
            return;
        }
        let field = |key: &str| header.split(',').rev().find_map(|s| s.strip_prefix(key));
        let id = field("i=")
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or_default();
        let size = || {
            let cols = field("c=")?.parse::<u16>().ok()?;
            let rows = field("r=")?.parse::<u16>().ok()?;
            ((1..=4096).contains(&cols) && (1..=4096).contains(&rows)).then_some((cols, rows))
        };
        let anchor = (field("U=") != Some("1") && size().is_some()).then_some(pos);
        let matches = |p: &Picture| p.id == id && p.alternate == alternate;
        let mut picture = match field("a=") {
            Some("d") => {
                self.upload = None;
                if field("d=") == Some("i") {
                    if let Some(p) = self.pictures.iter_mut().find(|p| matches(p)) {
                        p.size = None;
                        p.anchor = None;
                    }
                } else if field("d=") == Some("I") {
                    self.pictures.retain(|p| !matches(p));
                } else {
                    self.pictures.retain(|p| p.alternate != alternate);
                }
                return;
            }
            Some("p") => {
                self.upload = None;
                if let Some(p) = self.pictures.iter_mut().find(|p| matches(p)) {
                    p.size = size();
                    p.anchor = anchor;
                }
                return;
            }
            Some("t" | "T") => {
                self.upload = None;
                self.pictures.retain(|p| !matches(p));
                if id == 0
                    || id > 0xffffff
                    || field("f=") != Some("100")
                    || !matches!(field("t="), None | Some("d"))
                {
                    return;
                }
                Picture {
                    id,
                    alternate,
                    anchor: if field("a=") == Some("T") {
                        anchor
                    } else {
                        None
                    },
                    size: if field("a=") == Some("T") {
                        size()
                    } else {
                        None
                    },
                    data: String::new(),
                }
            }
            None if id == 0 => {
                let Some(upload) = self.upload.take() else {
                    return;
                };
                upload
            }
            _ => {
                self.upload = None;
                return;
            }
        };
        if chunk.is_empty()
            || chunk.len() > CHUNK
            || picture.data.len() + chunk.len() > MAX_BYTES
            || !chunk
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
        {
            return;
        }
        picture.data.push_str(chunk);
        if field("m=") == Some("1") {
            self.upload = Some(picture);
        } else if picture.data.starts_with("iVBORw0KGgoAAAANSUhEUg")
            && STANDARD.decode(&picture.data).is_ok()
        {
            self.pictures.push_back(picture);
            while self.pictures.len() > MAX_IMAGES
                || self.pictures.iter().map(|p| p.data.len()).sum::<usize>() > MAX_BYTES
            {
                self.pictures.pop_front();
            }
        }
    }

    pub fn replay(&self, alternate: bool) -> String {
        if self.pictures.is_empty() {
            return String::new();
        }
        let mut out = String::new();
        for picture in &self.pictures {
            // The first live output after reconnect may place an earlier
            // upload or redraw temporarily erased placeholder cells.
            if alternate != picture.alternate {
                continue;
            }
            if let Some((col, row)) = picture.anchor {
                write!(out, "\x1b[{};{}H", row + 1, col + 1).unwrap();
            }
            for (index, chunk) in picture.data.as_bytes().chunks(CHUNK).enumerate() {
                out.push_str("\x1b_G");
                if index == 0 {
                    if let Some((cols, rows)) = picture.size {
                        let virtual_flag = if picture.anchor.is_none() { "U=1," } else { "" };
                        write!(
                            out,
                            "a=T,i={},f=100,{virtual_flag}c={cols},r={rows},q=2,",
                            picture.id
                        )
                        .unwrap();
                    } else {
                        write!(out, "a=t,i={},f=100,q=2,", picture.id).unwrap();
                    }
                }
                let more = u8::from((index + 1) * CHUNK < picture.data.len());
                write!(
                    out,
                    "m={more};{}\x1b\\",
                    std::str::from_utf8(chunk).unwrap()
                )
                .unwrap();
            }
            if picture.anchor.is_some() {
                out.push_str("\x1b[H");
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use crate::remote_pty::screen::Screen;
    const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const CELLS: &str = "\x1b[38;2;0;0;42m\u{10eeee}\u{305}\u{10eeee}\x1b[0m";

    fn replay(screen: &Screen) -> String {
        String::from_utf8(screen.snapshot()).unwrap()
    }

    #[test]
    fn scrolls_alternate_images_off_the_screen() {
        let mut screen = Screen::new();
        screen.feed(
            format!("\x1b[?1049h\x1b[2;6H\x1b_Ga=T,i=42,c=2,r=1,f=100;{PNG}\x1b\\\x1b[24;1H\n")
                .as_bytes(),
            true,
        );
        assert!(replay(&screen).contains("\x1b[1;6H\x1b_Ga=T"));
        screen.feed(b"\n", true);
        assert!(!replay(&screen).contains(PNG));
    }

    #[test]
    fn restores_cursor_placement_at_upload_position_and_forgets_erases() {
        let mut screen = Screen::new();
        screen.feed(
            format!("\x1b[3;6H\x1b_Ga=T,i=42,c=2,r=1,f=100;{PNG}\x1b\\\x1b[7;12H").as_bytes(),
            true,
        );
        let snapshot = replay(&screen);
        assert!(snapshot.contains("\x1b[3;6H\x1b_Ga=T,i=42,f=100,c=2,r=1,"));
        assert!(snapshot.contains("\x1b[7;12H"));
        screen.feed(b"\x1b[2J", true);
        assert!(!replay(&screen).contains(PNG));
    }

    #[test]
    fn restores_chunked_virtual_images_across_temporary_erases() {
        let mut screen = Screen::new();
        let data = format!(
            "\x1b[?1049h\x1b_Ga=T,i=42,U=1,c=2,r=1,f=100,m=1;{}\x1b\\\x1b_Gm=0;{}\x1b\\{CELLS}",
            &PNG[..40],
            &PNG[40..]
        );
        for byte in data.as_bytes() {
            screen.feed(&[*byte], true);
        }
        let snapshot = replay(&screen);
        assert!(snapshot.contains("\x1b[?1047h\x1b_Ga=T,i=42,"));
        assert!(snapshot.contains(PNG));
        assert!(snapshot.contains(CELLS.split('\u{10eeee}').next().unwrap()));
        screen.feed(b"\x1b[2J", true);
        assert!(replay(&screen).contains(PNG));
        screen.feed(CELLS.as_bytes(), true);
        assert!(replay(&screen).contains(PNG));
        screen.feed(b"\x1b_Ga=d,d=I,i=42;\x1b\\", true);
        assert!(!replay(&screen).contains(PNG));
    }

    #[test]
    fn retains_pending_uploads_without_untrusted_headers() {
        let mut screen = Screen::new();
        screen.feed(
            format!("\x1b_Ga=t,f=100,i=42,extra=SECRET;{PNG}\x1b\\{CELLS}").as_bytes(),
            true,
        );
        assert!(replay(&screen).contains("a=t,i=42,f=100,q=2,m=0;"));
        assert!(!replay(&screen).contains("SECRET"));
        screen.feed(b"\x1b_Ga=p,i=42,U=1,c=2,r=1;\x1b\\", true);
        assert!(replay(&screen).contains(PNG));
        assert!(!replay(&screen).contains("SECRET"));
        screen.feed(b"\x1bc", true);
        screen.feed(CELLS.as_bytes(), true);
        assert!(!replay(&screen).contains(PNG));
    }
}
