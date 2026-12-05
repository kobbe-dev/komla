//! The PTY Proxy carries OSC 7577 resume reports (the Program Resume Protocol, rev 0.5) out of a
//! Managed Remote Terminal Session, as it does OSC 7501 statuses: tmux drops OSC sequences it
//! doesn't know.
//!
//! Komla gives the session the token its programs sign reports with, `OSC7577_TOKEN`, and checks
//! each report's mac itself, but it can't see the host's processes. So the proxy passes on only a
//! report whose mac checks out and whose program is running, watches that program, and once it
//! has been gone for a grace while the shell runs on, sends a `clear` signed with the token, as
//! Komla does for a local terminal's program. A session killed with its shell sends none: the
//! proxy goes with it, and the record stays for Komla to resume.
//!
//! tmux passes a report on only to a client attached to see it, so when one attaches the proxy
//! repeats each running program's latest report and the clears it sent meanwhile, signed again
//! with the time then, since Komla takes a report only within a minute of its time.

use std::collections::BTreeMap;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};

pub(crate) const RESUME_PREFIX: &[u8] = b"\x1b]7577;";
const TOKEN_ENV: &str = "OSC7577_TOKEN";
/// The spec's limit on a whole sequence, which Komla enforces too.
pub(crate) const MAX_REPORT_BYTES: usize = 2048;
/// How long a program is gone before its record goes, as Komla waits for a local one.
pub(crate) const EXIT_GRACE: Duration = Duration::from_secs(2);
/// How often the programs that reported are checked for having exited.
pub(crate) const POLL_INTERVAL: Duration = Duration::from_secs(1);
/// How far a report's time may be from the host's clock, as Komla allows.
const MAX_REPORT_AGE_SECONDS: u64 = 60;
// The programs it keeps track of at once; a shell rarely runs more than one that reports.
const MAX_PROGRAMS: usize = 64;

#[derive(Debug, PartialEq, Eq)]
enum Program {
    /// Its latest command: the report's fields besides `pid` and `time`.
    Reporting {
        fields: Vec<u8>,
        gone_since: Option<Instant>,
    },
    /// Cleared or gone, to tell a client that attaches.
    Ended,
}

#[derive(Debug, PartialEq, Eq)]
enum Report {
    Command { pid: i32, fields: Vec<u8> },
    Clear { pid: i32 },
}

pub(crate) struct ResumeRelay {
    token: Option<Vec<u8>>,
    is_running: fn(i32) -> bool,
    programs: BTreeMap<i32, Program>,
}

impl ResumeRelay {
    /// Takes the token the session offers its programs; without one, no report is passed on.
    pub(crate) fn from_environment() -> Self {
        let token = std::env::var_os(TOKEN_ENV)
            .map(|token| token.into_encoded_bytes())
            .filter(|token| !token.is_empty());
        Self::new(token, is_running)
    }

    pub(crate) fn new(token: Option<Vec<u8>>, is_running: fn(i32) -> bool) -> Self {
        Self {
            token,
            is_running,
            programs: BTreeMap::new(),
        }
    }

    /// Whether to pass on the report with this body: one signed with the token by a program that
    /// is running. It then watches the program.
    pub(crate) fn take(&mut self, body: &[u8], unix_time: u64) -> bool {
        let Some(report) = self.verify(body, unix_time) else {
            return false;
        };
        match report {
            Report::Clear { pid } => {
                self.programs.insert(pid, Program::Ended);
            }
            Report::Command { pid, fields } => {
                if !(self.is_running)(pid) {
                    return false;
                }
                let gone_since = None;
                self.programs
                    .insert(pid, Program::Reporting { fields, gone_since });
            }
        }
        self.forget_oldest_ended();
        true
    }

    /// How long until the programs that reported are checked again, if any is watched.
    pub(crate) fn next_poll(&self) -> Option<Duration> {
        self.programs
            .values()
            .any(|program| matches!(program, Program::Reporting { .. }))
            .then_some(POLL_INTERVAL)
    }

    /// A signed `clear` for each program gone for the grace, which it then counts as ended.
    pub(crate) fn poll(&mut self, now: Instant, unix_time: u64) -> Vec<Vec<u8>> {
        let mut clears = Vec::new();
        let is_running = self.is_running;
        for (&pid, program) in &mut self.programs {
            let Program::Reporting { gone_since, .. } = program else {
                continue;
            };
            if is_running(pid) {
                *gone_since = None;
                continue;
            }
            let since = *gone_since.get_or_insert(now);
            if now.duration_since(since) >= EXIT_GRACE {
                *program = Program::Ended;
                clears.extend(
                    self.token
                        .as_deref()
                        .map(|token| signed_sequence(token, pid, unix_time, b"clear=1")),
                );
            }
        }
        clears
    }

    /// For a client that attaches: each running program's latest report and a `clear` for each
    /// that ended, signed with the time now. The ended ones are told at every attach, as the
    /// first client to attach may be the phone's rather than Komla's; Komla ignores a `clear`
    /// for a program it no longer keeps a record of.
    pub(crate) fn repeat(&self, unix_time: u64) -> Vec<Vec<u8>> {
        let Some(token) = self.token.as_deref() else {
            return Vec::new();
        };
        self.programs
            .iter()
            .map(|(&pid, program)| match program {
                Program::Reporting { fields, .. } => signed_sequence(token, pid, unix_time, fields),
                Program::Ended => signed_sequence(token, pid, unix_time, b"clear=1"),
            })
            .collect()
    }

    fn forget_oldest_ended(&mut self) {
        while self.programs.len() > MAX_PROGRAMS {
            let ended = self
                .programs
                .iter()
                .find(|(_, program)| **program == Program::Ended)
                .map(|(&pid, _)| pid);
            let Some(pid) = ended.or_else(|| self.programs.keys().next().copied()) else {
                return;
            };
            self.programs.remove(&pid);
        }
    }

    /// The report a body carries once its mac checks out, read as Komla reads it.
    fn verify(&self, body: &[u8], unix_time: u64) -> Option<Report> {
        let token = self.token.as_deref()?;
        let at = rfind(body, b":mac=")?;
        let mac = &body[at + b":mac=".len()..];
        let signed = &body[..at];
        if mac.len() != 64 || !constant_time_eq(&mac_hex(signed, token), mac) {
            return None;
        }
        let mut pid = None;
        let mut clear = false;
        let mut has_argv = false;
        let mut has_time = false;
        let mut fields: Vec<&[u8]> = Vec::new();
        for field in signed.split(|&byte| byte == b':') {
            if let Some(value) = field.strip_prefix(b"pid=") {
                // Each once, as Komla reads them.
                if pid.is_some() {
                    return None;
                }
                pid = Some(i32::try_from(positive_decimal(value)?).ok()?);
            } else if let Some(value) = field.strip_prefix(b"time=") {
                // As Komla checks it, so a report printed again later, which a repeat would sign
                // with the time then, isn't taken.
                let time = positive_decimal(value)?;
                if has_time || time.abs_diff(unix_time) > MAX_REPORT_AGE_SECONDS {
                    return None;
                }
                has_time = true;
            } else {
                if field == b"clear=1" {
                    clear = true;
                } else if field.starts_with(b"argv=") {
                    has_argv = true;
                }
                fields.push(field);
            }
        }
        let pid = pid?;
        if !has_time {
            return None;
        }
        match (clear, has_argv) {
            (true, false) => Some(Report::Clear { pid }),
            (false, true) => Some(Report::Command {
                pid,
                fields: fields.join(&b':'),
            }),
            _ => None,
        }
    }
}

/// The OSC 7577 sequence for a report of `pid` with these fields, signed with the token.
fn signed_sequence(token: &[u8], pid: i32, unix_time: u64, fields: &[u8]) -> Vec<u8> {
    let mut body = format!("pid={pid}:time={unix_time}:").into_bytes();
    body.extend_from_slice(fields);
    let mac = mac_hex(&body, token);
    let mut sequence = RESUME_PREFIX.to_vec();
    sequence.extend_from_slice(&body);
    sequence.extend_from_slice(b":mac=");
    sequence.extend_from_slice(&mac);
    sequence.extend_from_slice(b"\x1b\\");
    sequence
}

/// SHA-256 of the body before `:mac=`, then `:`, then the token, in lowercase hex.
fn mac_hex(signed: &[u8], token: &[u8]) -> Vec<u8> {
    let mut hasher = Sha256::new();
    hasher.update(signed);
    hasher.update(b":");
    hasher.update(token);
    hasher
        .finalize()
        .iter()
        .flat_map(|byte| format!("{byte:02x}").into_bytes())
        .collect()
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    left.len() == right.len()
        && left
            .iter()
            .zip(right)
            .fold(0u8, |difference, (a, b)| difference | (a ^ b))
            == 0
}

/// Digits without a leading zero or a sign, as Komla reads `pid` and `time`.
fn positive_decimal(value: &[u8]) -> Option<u64> {
    if value.first().is_none_or(|&byte| byte == b'0') || !value.iter().all(u8::is_ascii_digit) {
        return None;
    }
    std::str::from_utf8(value).ok()?.parse().ok()
}

fn rfind(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .rposition(|window| window == needle)
}

/// Whether the program is running. One of another user's, such as init, isn't one of the
/// session's.
fn is_running(pid: i32) -> bool {
    unsafe { libc::kill(pid, 0) == 0 }
}

pub(crate) fn unix_time() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs())
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &[u8] = b"test-token";
    const NOW: u64 = 30;

    fn running(pid: i32) -> bool {
        pid < 1000
    }

    fn relay() -> ResumeRelay {
        ResumeRelay::new(Some(TOKEN.to_vec()), running)
    }

    /// A body signed as a program signs it.
    fn body(fields: &str, token: &[u8]) -> Vec<u8> {
        let mac = String::from_utf8(mac_hex(fields.as_bytes(), token)).unwrap();
        format!("{fields}:mac={mac}").into_bytes()
    }

    #[test]
    fn passes_on_a_signed_report_from_a_running_program() {
        let mut relay = relay();
        assert!(relay.take(&body("pid=7:time=1:argv=cGk=:cwd=Lw==", TOKEN), NOW));
        assert_eq!(relay.next_poll(), Some(POLL_INTERVAL));
    }

    #[test]
    fn holds_back_a_report_signed_otherwise_or_from_a_program_that_is_gone() {
        let mut relay = relay();
        assert!(!relay.take(&body("pid=7:time=1:argv=cGk=", b"other"), NOW));
        assert!(!relay.take(b"pid=7:time=1:argv=cGk=:mac=00", NOW));
        assert!(!relay.take(&body("pid=4000:time=1:argv=cGk=", TOKEN), NOW));
        assert!(!relay.take(&body("pid=0:time=1:argv=cGk=", TOKEN), NOW));
        assert!(!relay.take(&body("pid=7:time=1", TOKEN), NOW));
        assert!(!relay.take(&body("pid=7:time=+30:argv=cGk=", TOKEN), NOW));
        assert!(!relay.take(&body("pid=7:time=030:argv=cGk=", TOKEN), NOW));
        assert!(!relay.take(&body("pid=7:time=30:time=30:argv=cGk=", TOKEN), NOW));
        assert!(!relay.take(&body("pid=7:pid=8:time=30:argv=cGk=", TOKEN), NOW));
        // Printed again a minute later.
        assert!(!relay.take(&body("pid=7:time=1:argv=cGk=", TOKEN), NOW + 60));
        assert!(!relay.take(&body("pid=7:argv=cGk=", TOKEN), NOW));
        assert!(!ResumeRelay::new(None, running).take(&body("pid=7:time=1:argv=cGk=", TOKEN), NOW));
        assert_eq!(relay.next_poll(), None);
    }

    #[test]
    fn clears_a_program_gone_for_the_grace_and_tells_each_client_that_attaches() {
        fn gone(_: i32) -> bool {
            false
        }
        let mut relay = relay();
        assert!(relay.take(&body("pid=7:time=1:argv=cGk=", TOKEN), NOW));
        relay.is_running = gone;
        let start = Instant::now();
        assert!(relay.poll(start, 100).is_empty());
        let clears = relay.poll(start + EXIT_GRACE, 102);
        assert_eq!(clears, vec![signed_sequence(TOKEN, 7, 102, b"clear=1")]);
        assert_eq!(relay.next_poll(), None);
        // Told again to each client that attaches, as the first may not be Komla's.
        for time in [200, 201] {
            assert_eq!(
                relay.repeat(time),
                vec![signed_sequence(TOKEN, 7, time, b"clear=1")]
            );
        }
    }

    #[test]
    fn repeats_the_latest_report_signed_with_the_time_then() {
        let mut relay = relay();
        assert!(relay.take(&body("pid=7:time=1:argv=cGk=", TOKEN), NOW));
        assert!(relay.take(&body("pid=7:time=2:argv=cGk=,LS1z:cwd=Lw==", TOKEN), NOW));
        let repeated = relay.repeat(500);
        assert_eq!(
            repeated,
            vec![signed_sequence(TOKEN, 7, 500, b"argv=cGk=,LS1z:cwd=Lw==")]
        );
        // The repeat is a report Komla takes, signed as a program signs one.
        let body = &repeated[0][RESUME_PREFIX.len()..repeated[0].len() - 2];
        assert!(relay.take(body, 500));
    }

    #[test]
    fn forgets_a_program_that_clears() {
        let mut relay = relay();
        assert!(relay.take(&body("pid=7:time=1:argv=cGk=", TOKEN), NOW));
        assert!(relay.take(&body("pid=7:time=2:clear=1", TOKEN), NOW));
        assert_eq!(relay.next_poll(), None);
        assert_eq!(
            relay.repeat(9),
            vec![signed_sequence(TOKEN, 7, 9, b"clear=1")]
        );
    }
}
