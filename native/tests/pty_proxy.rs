#![cfg(unix)]

use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

/// A tmux server of the test's own, away from any the user runs.
struct Tmux {
    directory: tempfile::TempDir,
}

impl Tmux {
    fn command(&self) -> Command {
        let mut command = Command::new("tmux");
        command
            .args(["-L", "komla-proxy-test"])
            .env("TMUX_TMPDIR", self.directory.path())
            .env_remove("TMUX")
            .env_remove("TMUX_PANE");
        command
    }

    fn status(&self, session: &str) -> String {
        let output = self
            .command()
            .args(["show-options", "-qv", "-t", &format!("={session}:")])
            .arg("@komla_status")
            .output()
            .unwrap();
        String::from_utf8_lossy(&output.stdout)
            .trim_end()
            .to_owned()
    }

    fn wait_for_status(&self, session: &str, expected: &str) {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let status = self.status(session);
            if status == expected {
                return;
            }
            assert!(
                Instant::now() < deadline,
                "the session's status stayed {status:?}, not {expected:?}"
            );
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

impl Drop for Tmux {
    fn drop(&mut self) {
        let _ = self.command().arg("kill-server").output();
    }
}

fn touch(path: &Path) {
    std::fs::write(path, "").unwrap();
}

#[test]
fn keeps_the_session_status_at_the_program_report_without_a_client() {
    if Command::new("tmux").arg("-V").output().is_err() {
        eprintln!("skipped: no tmux");
        return;
    }
    let tmux = Tmux {
        directory: tempfile::tempdir().unwrap(),
    };
    let steps = tmux.directory.path();
    let program = format!(
        r"printf '\033]7501;state=working:app=x\033\\'
until [ -e {go} ]; do sleep 0.05; done
printf '\033]7501;state=idle:app=x\007'
until [ -e {stop} ]; do sleep 0.05; done
printf '\033]7501;state=clear\007'
exec sleep 60",
        go = steps.join("go").display(),
        stop = steps.join("stop").display(),
    );
    let started = tmux
        .command()
        .args(["new-session", "-d", "-s", "komla-t1", "--"])
        .arg(env!("CARGO_BIN_EXE_komla"))
        .args(["__pty-proxy", "sh", "-c", &program])
        .status()
        .unwrap();
    assert!(started.success());

    // No client is attached: the passthrough reaches no one, but the session holds the status.
    tmux.wait_for_status("komla-t1", "state=working:app=x");
    touch(&steps.join("go"));
    tmux.wait_for_status("komla-t1", "state=idle:app=x");
    touch(&steps.join("stop"));
    tmux.wait_for_status("komla-t1", "");
}

/// Runs the proxy on a pty of `script`'s, which copies what it writes.
#[cfg(target_os = "linux")]
fn proxy_output(token: &str, program: &str) -> Option<String> {
    let has = |tool: &str| {
        Command::new("sh")
            .args(["-c", &format!("command -v {tool}")])
            .output()
            .is_ok_and(|output| output.status.success())
    };
    if !has("script") || !has("sha256sum") {
        eprintln!("skipped: no script or sha256sum");
        return None;
    }
    let proxy = format!(
        "{} __pty-proxy sh -c {}",
        env!("CARGO_BIN_EXE_komla"),
        shell_word(program)
    );
    let output = Command::new("script")
        .args(["-qfec", &proxy, "/dev/null"])
        .env("OSC7577_TOKEN", token)
        .env_remove("TMUX")
        .env_remove("TMUX_PANE")
        .output()
        .unwrap();
    Some(String::from_utf8_lossy(&output.stdout).into_owned())
}

#[cfg(target_os = "linux")]
fn shell_word(text: &str) -> String {
    format!("'{}'", text.replace('\'', r"'\''"))
}

#[cfg(target_os = "linux")]
#[test]
fn passes_on_a_signed_resume_report_and_clears_it_once_its_program_exits() {
    // A program signs its report with the token and exits a moment later; its shell runs on.
    let report = r#"body="pid=$$:time=$(date +%s):argv=cGk="
mac=$(printf '%s' "$body:secret" | sha256sum | cut -d' ' -f1)
printf '\033]7577;%s:mac=%s\033\\' "$body" "$mac"
printf '\033]7577;pid=1:time=1:argv=cGk=:mac=%064d\033\\' 0
echo "reporter $$"
sleep 0.3"#;
    let program = format!("sh -c {}; sleep 4", shell_word(report));
    let Some(output) = proxy_output("secret", &program) else {
        return;
    };
    let pid = output
        .split("reporter ")
        .nth(1)
        .and_then(|rest| rest.split_whitespace().next())
        .expect("the program printed its pid");
    let wrapped = format!("\x1bPtmux;\x1b\x1b]7577;pid={pid}:time=");
    let reports: Vec<&str> = output.split(&wrapped).skip(1).collect();
    assert_eq!(reports.len(), 2, "a report and a clear in {output:?}");
    assert!(reports[0].contains(":argv=cGk=:mac="), "{output:?}");
    assert!(reports[1].contains(":clear=1:mac="), "{output:?}");
    // One signed otherwise goes as it came, for tmux to drop.
    assert!(output.contains("\x1b]7577;pid=1:time=1:argv=cGk=:mac=000"));
    assert!(!output.contains("\x1bPtmux;\x1b\x1b]7577;pid=1:"));
}
