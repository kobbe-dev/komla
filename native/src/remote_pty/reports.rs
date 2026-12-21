//! Keep program state even while no desktop is attached. Completed turns
//! come through hooks, so only repeat ongoing statuses on a fresh attachment.
use std::os::fd::RawFd;
use std::time::Instant;

use crate::program_resume::{self, ResumeRelay};
use crate::pty_proxy::{self, Filtered, ProgramReport, StatusFilter};

pub struct Reports {
    pub schedules: crate::reminders::Scheduler,
    filter: StatusFilter,
    resume: ResumeRelay,
    latest: Option<ProgramReport>,
    pub revision: u64,
    reporter: Option<libc::pid_t>,
    shell: libc::pid_t,
    pending: Option<Instant>,
    checked: Instant,
}

impl Reports {
    pub fn new(shell: u32) -> Self {
        Self {
            schedules: Default::default(),
            filter: StatusFilter::direct(),
            resume: ResumeRelay::from_environment(),
            latest: None,
            revision: 0,
            reporter: None,
            shell: shell as _,
            pending: None,
            checked: Instant::now(),
        }
    }
    pub fn feed(&mut self, fd: RawFd, data: &[u8]) -> Filtered {
        self.schedules.output(data);
        let mut filtered = self.filter.feed_with(data, &mut |body| {
            self.resume.take(body, program_resume::unix_time())
        });
        if self.filter.has_carry() {
            self.pending.get_or_insert_with(Instant::now);
        } else {
            self.pending = None;
        }
        for report in filtered.reports.drain(..) {
            self.schedules.report(fd, &report);
            self.revision += 1;
            self.reporter = match report {
                ProgramReport::Ongoing(_) => pty_proxy::foreground_group(fd),
                _ => None,
            };
            self.latest = Some(report);
        }
        filtered
    }
    pub fn replay(&self, missed_status: bool) -> Vec<u8> {
        // Only recover a completion or clear if this viewer missed it.
        // Repeating an already delivered completion could notify twice.
        let mut bytes = match &self.latest {
            Some(ProgramReport::Ongoing(status)) => status.clone(),
            Some(ProgramReport::Reporting(status)) if missed_status => status.clone(),
            Some(ProgramReport::Clear) if missed_status => pty_proxy::CLEAR_REPORT.to_vec(),
            _ => Vec::new(),
        };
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
                self.revision += 1;
                self.schedules.report(fd, &ProgramReport::Clear);
                self.latest = Some(ProgramReport::Clear);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovery_repeats_only_missed_turn_endings() {
        let mut reports = Reports::new(1);
        assert!(reports.replay(true).is_empty());
        reports.feed(-1, pty_proxy::CLEAR_REPORT);
        assert_eq!(reports.replay(true), pty_proxy::CLEAR_REPORT);
        assert!(reports.replay(false).is_empty());
        let done = b"\x1b]7501;state=done\x07";
        let previous = reports.revision;
        reports.feed(-1, done);
        assert_ne!(reports.revision, previous);
        assert_eq!(reports.replay(true), done);
        assert!(reports.replay(false).is_empty());
    }
}
