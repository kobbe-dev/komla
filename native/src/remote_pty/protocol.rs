//! Big-endian u32 body length, kind byte, then payload. Every server frame
//! also has a u64 sequence after kind. The snapshot includes all events up to
//! and including its sequence. No input replay on a broken connection.
use std::io::{self, Read, Write};

use anyhow::{ensure, Result};

pub const VERSION: u8 = 1;
pub const ATTACH: u8 = 1;
pub const STOP: u8 = 2;
pub const INPUT: u8 = 3;
pub const RESIZE: u8 = 4;
pub const DETACH: u8 = 5;
pub const ATTACH_RECOVERABLE: u8 = 6;
pub const SEARCH: u8 = 7;
pub const MATCHES: u8 = 22;
pub const HELLO: u8 = 16;
pub const SNAPSHOT: u8 = 17;
pub const OUTPUT: u8 = 18;
pub const SIZE: u8 = 19;
pub const EXIT: u8 = 20;
pub const RESYNC: u8 = 21;
pub const MAX_REQUEST: usize = 64 * 1024;
pub const MAX_RESPONSE: usize = 8 * 1024 * 1024;

pub fn request(writer: &mut impl Write, kind: u8, payload: &[u8]) -> io::Result<()> {
    writer.write_all(&((1 + payload.len()) as u32).to_be_bytes())?;
    writer.write_all(&[kind])?;
    writer.write_all(payload)
}

pub fn response(kind: u8, seq: u64, data: &[u8]) -> Vec<u8> {
    let mut buf = Vec::with_capacity(13 + data.len());
    buf.extend_from_slice(&((9 + data.len()) as u32).to_be_bytes());
    buf.push(kind);
    buf.extend_from_slice(&seq.to_be_bytes());
    buf.extend_from_slice(data);
    buf
}

pub fn read_response(reader: &mut impl Read) -> Result<Vec<u8>> {
    let mut len = [0; 4];
    reader.read_exact(&mut len)?;
    let n = u32::from_be_bytes(len) as usize;
    ensure!(
        (9..=MAX_RESPONSE).contains(&n),
        "invalid PTY response length"
    );
    let mut body = vec![0; n];
    reader.read_exact(&mut body)?;
    Ok(body)
}

#[derive(Clone, Copy, PartialEq)]
pub struct Size(pub u16, pub u16);
impl Size {
    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        let &[a, b, c, d] = bytes else { return None };
        let size = Self(u16::from_be_bytes([a, b]), u16::from_be_bytes([c, d]));
        ((2..=400).contains(&size.0) && (2..=200).contains(&size.1)).then_some(size)
    }
    pub fn bytes(self) -> [u8; 4] {
        let [a, b] = self.0.to_be_bytes();
        let [c, d] = self.1.to_be_bytes();
        [a, b, c, d]
    }
}
