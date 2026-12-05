---
status: accepted
---

# Resume agents from the commands they report with OSC 7577

Restarting a workspace, including after Komla quits or a workspace comes back from the Trash, ran
the preset's continue command in one new terminal. That command can only reopen the folder's latest
session (`claude --resume`, `codex resume`), so a workspace with three agent tabs came back as one,
showing whichever session was newest. Several presets can't resume per folder at all and start
fresh.

Komla will instead take the Program Resume Protocol (OSC 7577, rev 0.5, from the Rex terminal), the
companion of the Program Status Protocol (OSC 7501) it already takes. A program reports the command
that resumes its current session, such as `pi --session <id>`, and Komla runs that command again
after a restart, each in its terminal's place.

- **Trust.** Each local PTY gets its own random `OSC7577_TOKEN`. A report counts only when its mac
  is right, its time is within 60 seconds and no older than that pid's last report, and its pid is
  running, so text a program merely prints (`cat log`) can't plant a command. As it starts, Komla drops the
  token it inherited from the terminal that started it, and background setup steps and other
  commands get none. A visible setup step's terminal gets one, but its reports aren't kept: the step starts
  its program again on restart.
- **What is run.** Komla runs a reported command again only when its program is one an agent preset
  starts, matched by name, case and extension aside on Windows. A launcher or shell a preset starts
  the agent with (`npx`, `node`, `bash`) doesn't count, as it says nothing of what it would run.
  Arguments aren't checked: agent CLIs take options that run commands, so the allow-list protects
  against printed text, not against a process that holds the token. A restart checks a saved
  command against the presets again, so one whose preset is gone isn't run. A report from another
  program, such as an editor the agent opens, leaves the agent's record alone, and a program's
  exit or clear forgets only its own record. The spec suggests an allow-list, a
  prompt or per-program opt-in. The allow-list asks nothing of the user and covers what Komla
  exists for. A confirmation prompt for other programs can come later.
- **Where it lives.** The record belongs to the Terminal and is kept on its workspace, in
  `workspaces.json`, which Komla now writes readable only by the user, as the spec requires.
- **Lifetime.** The program's `clear`, its own exit while its shell runs on (after a 2 second
  grace), closing its tab, or a new program starting in the terminal forgets it. Quitting Komla,
  stopping the workspace, or its PTY ending keeps it, as the spec asks.
- **Running it.** Each argument is quoted whole for the shell (POSIX single quotes, or PowerShell's
  call operator with Legacy native arguments), so it reaches the program unchanged. The spec asks
  that no shell source be built from an argument at all. Komla's terminals start their command
  through the user's login shell, so that PATH and version managers apply, and quoting is the
  only way through that shell. Quoting is closed and reopened between braces, so Komla's
  `{{name}}` placeholders never match a program's text. A command whose `cwd` is gone is skipped.
  A primary agent without a command of its own runs the continue command, which stays for agents
  that don't report, or starts a new session when another tab resumes a session of the same agent,
  which the continue command could reopen. The primary Terminal's record is marked when saved, since a local workspace
  keeps no Terminals across a relaunch.
- **Layout.** A workspace saves its tabs and splits with each terminal besides the agent's and the
  Setup steps' by its id and name, as it saved the places of its browsers and notes. A restart
  starts a terminal for each one whose agent reported how to resume it, and records which one it
  stands in for, so the window puts it in that place and saves the layout again with it; a record
  the layout doesn't show gets a tab of its own. A terminal without one, as a shell, doesn't come
  back, and the split it was in closes up: an empty shell has lost what made it worth keeping, and
  what ran in it isn't run again, as Komla can't tell a dev server from a `rm`. Local and SSH
  workspaces do the same.

- **SSH workspaces.** Their programs run under tmux on the host, which drops OSC sequences it
  doesn't know, and Komla can't see the host's processes. The Remote Companion's PTY proxy, which
  already carries OSC 7501 past tmux, offers the token the session script exports, passes on in
  tmux passthrough only a report signed with it, within a minute of the host's clock, by a
  running program of the user's, and sends a signed `clear` once that program has been gone for
  the grace while the shell runs on. A killed session takes the proxy with it and sends none, so
  stopping the workspace keeps its records, as does a session that died, as when the host ran out of memory. tmux
  passes passthrough only to an attached client, so when Komla attaches again the proxy repeats
  each running program's latest report and the clears it sent meanwhile, signed again with the
  time then; it holds the token, so this asks no more trust of it than of the shell it starts.
  Each terminal's token is derived from its id with a key of the installation's, so it is the
  same at every attach without being saved with the workspace or sent to the window. Like the
  installation key, it reaches the host in the script of the ssh session that starts tmux, whose
  command line the host's other users can read while it runs: briefly when it starts an agent,
  but for as long as Komla is attached when it attaches to a session that was already running. A
  report still counts only when it comes through the pane, which only the user's own processes
  write to, with a time within a minute and the pid of one of the user's running programs.

Not yet: WSL terminals, whose pids belong to the WSL VM.
