use anyhow::{bail, Context};
use komla::COMPANION_PROTOCOL_VERSION;

mod automation;
mod claude_sessions;
mod cli;
mod clock;
mod desktop;
#[cfg(unix)]
mod exec_channel;
mod fs_util;
mod help;
mod hook_journal;
mod host_changes;
mod lifecycle;
mod mailbox;
#[cfg(unix)]
mod observer;
mod offline_workspace;
mod outbox;
#[cfg(unix)]
mod program_resume;
#[cfg(unix)]
mod pty_proxy;
mod random;
#[cfg(unix)]
mod reminders;
#[cfg(unix)]
mod remote_control;
#[cfg(unix)]
mod remote_pty;
mod runtime;
mod scanner;
mod scratch_trust;
mod search;
#[cfg(test)]
mod test_watchdog;
mod transport;

fn main() {
    if let Err(error) = run() {
        let reported = error.downcast_ref::<cli::ReportedCliError>().is_some()
            || error.downcast_ref::<cli::CliExit>().is_some();
        if !reported {
            eprintln!("{error:#}");
        }
        std::process::exit(cli::exit_code(&error));
    }
}

fn run() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("version") => {
            println!(
                "{{\"name\":\"komla\",\"version\":\"{}\",\"protocolVersion\":{}}}",
                env!("CARGO_PKG_VERSION"),
                COMPANION_PROTOCOL_VERSION
            );
            Ok(())
        }
        Some("help") => {
            cli::print_help_for(&args[2..]);
            Ok(())
        }
        Some("--help" | "-h") => {
            cli::print_help();
            Ok(())
        }
        #[cfg(unix)]
        Some("__companion-start") => observer::start("__companion-owner", args.get(2..3).context("observer config required")?),
        #[cfg(unix)]
        Some("__companion-owner") => runtime::serve_detached(args.get(2).context("observer config required")?),
        Some("__companion") => {
            let config_path = args
                .get(2)
                .context("internal companion configuration path is required")?;
            runtime::serve(config_path)
        }
        // helpers/notify.sh on the SSH host passes hook input to the companion in this form.
        Some("notify") if is_companion_notify_invocation(&args) => {
            mailbox::ingest(&args)
        }
        // Run by the desktop over SSH to set up and run phone access to this host.
        #[cfg(unix)]
        Some("__terminal-schedule")=>reminders::desktop(args.get(2).context("terminal required")?),
        #[cfg(unix)]
        Some("__phone-init") => {
            let state_dir = args.get(2).context("usage: komla __phone-init <state-dir>")?;
            remote_control::init(state_dir)
        }
        #[cfg(unix)]
        Some("__phone-start") => observer::start("__phone-owner", args.get(2..4).context("phone config and runtime required")?),
        #[cfg(unix)]
        Some("__phone-stop") => remote_control::stop(args.get(2).context("phone directory required")?),
        #[cfg(unix)]
        Some("__phone-serve" | "__phone-owner") => {
            let config = args.get(2).context("usage: komla __phone-serve <config>")?;
            let runtime = if args[1] == "__phone-owner" { Some(args.get(3).context("phone runtime required")?.as_str()) } else { None };
            remote_control::serve(config, runtime)
        }
        // Run by the desktop over SSH when its user interrupts an agent.
        Some("__relay-interrupt") => {
            let (Some(inbox), Some(terminal_id)) = (args.get(2), args.get(3)) else {
                bail!("usage: komla __relay-interrupt <inbox> <terminal-id> <source>...");
            };
            mailbox::relay_interrupt(std::path::Path::new(inbox), terminal_id, &args[4..]);
            Ok(())
        }
        // Run by the desktop over SSH when its user sees an agent's done.
        Some("__relay-seen") => {
            let [inbox, terminal_id, source, delivery_id] = args.get(2..6).unwrap_or_default()
            else {
                bail!("usage: komla __relay-seen <inbox> <terminal-id> <source> <delivery-id>");
            };
            mailbox::relay_seen(std::path::Path::new(inbox), terminal_id, source, delivery_id);
            Ok(())
        }
        // Run by the desktop over SSH to search an SSH workspace's file contents.
        Some("__search") => search::run(&args[2..]),
        // Run by the desktop over SSH after it makes a Scratch folder on this host.
        Some("__trust-scratch-folder") => scratch_trust::command(&args[2..]),
        // Started by the desktop over its SSH session to run its shell commands (ADR 0003).
        #[cfg(unix)]
        Some("__exec-channel") => exec_channel::run(),
        // Runs the shell of each Managed Remote Terminal Session, for OSC 7501 statuses.
        #[cfg(unix)]
        Some("__pty-proxy") => pty_proxy::run(&args[2..]),
        #[cfg(unix)]
        Some("__remote-pty") => remote_pty::run(&args[2..]),
        Some(_) => cli::run(&args[1..]),
        _ => cli::usage!("usage: komla <launch|preview|title|notify|settings|skill|context|workspace|agent|desktop|git|mcp|automation|version> [arguments]"),
    }
}

fn is_companion_notify_invocation(args: &[String]) -> bool {
    args.len() == 6
        && args
            .get(2..5)
            .is_some_and(|values| values.iter().all(|argument| !argument.starts_with('-')))
}

#[cfg(test)]
mod tests {
    use super::is_companion_notify_invocation;

    #[test]
    fn companion_notification_accepts_a_leading_hyphen_terminal_id() {
        let args = vec![
            "komla".to_owned(),
            "notify".to_owned(),
            "/tmp/inbox".to_owned(),
            "codex".to_owned(),
            "Stop".to_owned(),
            "-terminal".to_owned(),
        ];

        assert!(is_companion_notify_invocation(&args));
    }
}
