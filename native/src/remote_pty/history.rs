//! Reconstruct scrollback from cells. Replaying the original PTY bytes could
//! repeat side effects such as clipboard writes.
use std::fmt::Write;

use avt::{Color, Line, Pen, Vt};
use unicode_width::UnicodeWidthChar;

// Independently cap the history portion of the initial snapshot.
const MAX_HISTORY_BYTES: usize = 512 * 1024;

pub fn replay(vt: &Vt, links: &super::links::Links) -> String {
    let rows = vt.size().1;
    let history = vt.lines().count().saturating_sub(rows);
    if history == 0 {
        return String::new();
    }
    let lines: Vec<_> = vt.lines().take(history).collect();
    let link_rows = links.history();
    let mut link_rows = link_rows.iter().rev();
    let mut encoded = Vec::new();
    let mut remaining = MAX_HISTORY_BYTES;
    for (i, line) in lines.into_iter().rev().enumerate() {
        let row = encode(line, i == 0);
        let row = if let Some(tags) = link_rows.next() {
            links.row(&row, tags)
        } else {
            row
        };
        let Some(left) = remaining.checked_sub(row.len()) else {
            break;
        };
        remaining = left;
        encoded.push(row);
    }
    let mut out = String::new();
    for row in encoded.iter().rev() {
        out.push_str(row);
    }
    // Trigger a pending wrap into the first visible row before positioning
    // the cursor for avt's screen dump.
    if !out.ends_with('\n') {
        out.push_str(" \r");
    }

    out
}

fn encode(line: &Line, at_viewport: bool) -> String {
    // TextUnwrapper exposes avt's private wrap flag even on a full-width
    // line followed by an explicit newline.
    let wraps = avt::util::TextUnwrapper::new().push(line).is_none();
    let mut cells = line.cells();
    // avt uses the whole current pen for blank cells on a new scrolled
    // row. xterm erases with the background only. Keep interior spaces.
    let mut fill = 0;
    let mut background = None;
    if !wraps {
        if let Some(last) = cells.last() {
            background = last.pen().background();
            fill = cells
                .iter()
                .rev()
                .take_while(|c| c.width() == 1 && c.char() == ' ' && c.pen() == last.pen())
                .count();
            cells = &cells[..cells.len() - fill];
        }
    }
    let mut out = String::new();
    let mut current = Pen::default();
    for cell in cells.iter().filter(|c| c.width() != 0) {
        if *cell.pen() != current {
            current = *cell.pen();
            style(&mut out, &current);
        }
        out.push(cell.char());
    }
    if !current.is_default() {
        out.push_str("\x1b[0m");
    }
    if wraps && at_viewport {
        // avt allocates a column for combining marks. Keep the next row
        // from overwriting history when xterm combines them instead.
        for cell in cells {
            if cell.width() == 1 && cell.char().width() == Some(0) {
                out.push(' ');
            }
        }
    } else if !wraps {
        if let Some(color) = background.filter(|_| fill > 0) {
            out.push_str("\x1b[0");
            write_color(&mut out, 48, color);
            out.push('m');
            out.push_str(&" ".repeat(fill));
            out.push_str("\x1b[0m");
        } else if cells.is_empty() {
            // A blank continuation still has to trigger the pending wrap.
            out.push(' ');
        }
        out.push_str("\r\n");
    }
    out
}

fn style(out: &mut String, pen: &Pen) {
    out.push_str("\x1b[0");
    for (enabled, code) in [
        (pen.is_bold(), ";1"),
        (pen.is_faint(), ";2"),
        (pen.is_italic(), ";3"),
        (pen.is_underline(), ";4"),
        (pen.is_blink(), ";5"),
        (pen.is_inverse(), ";7"),
        (pen.is_strikethrough(), ";9"),
    ] {
        if enabled {
            out.push_str(code);
        }
    }
    for (code, color) in [(38, pen.foreground()), (48, pen.background())] {
        if let Some(color) = color {
            write_color(out, code, color);
        }
    }
    out.push('m');
}

fn write_color(out: &mut String, code: u8, color: Color) {
    match color {
        Color::Indexed(i) => write!(out, ";{code};5;{i}").unwrap(),
        Color::RGB(c) => write!(out, ";{code};2;{};{};{}", c.r, c.g, c.b).unwrap(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_combining_text_within_history() {
        let mut vt = Vt::new(8, 2);
        vt.feed_str("e\u{301}abcdefgh\r\nnext\r\nvisible\r\n");
        assert!(replay(&vt, &Default::default()).starts_with("e\u{301}abcdefgh\r\n"));
    }

    #[test]
    fn keeps_the_newest_complete_rows_under_the_byte_limit() {
        let mut vt = Vt::new(400, 2);
        vt.feed_str("oldest\r\n");
        let row = "\x1b[31ma\x1b[32mb".repeat(200) + "\x1b[0m\r\n";
        for _ in 0..250 {
            vt.feed_str(&row);
        }
        vt.feed_str("\x1b[0mnewest\r\nvisible\r\n");
        let output = replay(&vt, &Default::default());
        assert!(output.len() <= MAX_HISTORY_BYTES + 4);
        assert!(!output.contains("oldest"));
        assert!(output.contains("newest\r\n"));
        assert!(output.starts_with("\x1b[0;38;5;1ma"));
    }
}
