//! Keep program state even while no desktop is attached. Completed turns
//! come through hooks, so only repeat ongoing statuses on a fresh attachment.
use std::os::fd::RawFd;
use std::time::Instant;

use crate::program_resume::{self, ResumeRelay};
use crate::pty_proxy::{self, Filtered, ProgramReport, StatusFilter};

pub struct Reports {
    filter: StatusFilter,
    resume: ResumeRelay,
    ongoing: Option<Vec<u8>>,
    reporter: Option<libc::pid_t>,
    shell: libc::pid_t,
    pending: Option<Instant>,
    checked: Instant,
}

impl Reports {
    pub fn new(shell: u32) -> Self {
        Self {
            filter: StatusFilter::direct(),
            resume: ResumeRelay::from_environment(),
            ongoing: None,
            reporter: None,
            shell: shell as _,
            pending: None,
            checked: Instant::now(),
        }
    }
    pub fn feed(&mut self, fd: RawFd, data: &[u8]) -> Filtered {
        let mut filtered = self.filter.feed_with(data, &mut |body| {
            self.resume.take(body, program_resume::unix_time())
        });
        if self.filter.has_carry() {
            self.pending.get_or_insert_with(Instant::now);
        } else {
            self.pending = None;
        }
        for report in filtered.reports.drain(..) {
            self.ongoing = match report {
                ProgramReport::Ongoing(bytes) => Some(bytes),
                _ => None,
            };
            self.reporter = self
                .ongoing
                .as_ref()
                .and_then(|_| pty_proxy::foreground_group(fd));
        }
        filtered
    }
    pub fn replay(&self) -> Vec<u8> {
        let mut bytes = self.ongoing.clone().unwrap_or_default();
        for report in self.resume.repeat(program_resume::unix_time()) {
            bytes.extend(report);
        }
        bytes
    }
    pub fn flush(&mut self) -> Vec<u8> {
        self.pending = None;
        self.filter.flush()
    }

    pub fn tick(&mut self, fd: RawFd) -> Vec<u8> {
        let mut output = Vec::new();
        if self
            .pending
            .is_some_and(|t| t.elapsed() >= pty_proxy::CARRY_FLUSH_DELAY)
        {
            output = self.flush();
        }
        if self.checked.elapsed() >= program_resume::POLL_INTERVAL {
            self.checked = Instant::now();
            if self.reporter.is_some_and(|group| {
                group != self.shell
                    && (!pty_proxy::group_exists(group)
                        || pty_proxy::foreground_group(fd) == Some(self.shell))
            }) {
                self.ongoing = None;
                self.reporter = None;
                output.extend(pty_proxy::CLEAR_REPORT);
            }
            for clear in self.resume.poll(self.checked, program_resume::unix_time()) {
                output.extend(clear);
            }
        }
        output
    }
}
