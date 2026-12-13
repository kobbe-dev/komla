# Persistent remote terminals without tmux

New SSH terminals use the Unix companion by default.
Enable **Use legacy tmux terminals** under a host’s advanced
settings to use tmux for new tabs. The observer runs independently on native hosts.
Direct phone access runs in a separate detached process. Host automations
use the most recently connected installation's companion configuration.
Offline CLI launches use the calling workspace's companion configuration.
Existing tmux tabs keep their original backend.
Keep tmux available during the rollout for existing sessions and as a per-host fallback.

## What should work

Start an agent on a Linux or macOS SSH host, quit Komla, and let the agent keep
working. Open Komla on another computer or a trusted phone and see the same
running process, current screen and recent scrollback. Disconnecting releases a
viewer. An explicit stop ends the session. A host reboot or loss of the process
holding the PTY ends it too. Starting a new agent from a saved conversation
remains a separate recovery action.

Local terminals and the existing desktop platforms stay in scope for regression
testing only. Native Windows SSH hosts are outside this first release.

## Proposed architecture

```text
Desktop xterm.js ↔ Electron main ↔ ssh -T ↔ Komla attach helper ─┐
Trusted phone ↔ existing host remote control service ──────────┤
                                                              │ private Unix socket
                                              Komla PTY owner ─┴─ PTY ↔ shell / agent
```

Ship both roles in the existing Rust binary. Run one detached owner per terminal
under the SSH user. This isolates crashes and lets each session finish on the
binary version that launched it. Measure the per-process memory and startup cost
before committing to this model. The replaceable per-installation observer can
restart without taking the PTY with it. Share session discovery across installations
for the same host user, retaining the installation responsible for hook delivery.

Use a dedicated binary SSH stream per attachment, with connection sharing where
available. Keep short-lived commands on the [exec channel](adr/0003-run-ssh-commands-through-a-companion-exec-channel.md).
The attach helper owns no shell. Closing its stdin or losing SSH detaches it.
The owner continuously drains the PTY, even with zero viewers.

## Delivery sequence

### 1. Prove persistence and screen restoration first

Build a developer-only Rust harness using the PTY setup in
[`pty_proxy.rs`](../native/src/pty_proxy.rs). Start a detached owner with its
own session, no inherited SSH descriptors and a private socket. Connect over
SSH without allocating a second PTY. Test on a host without tmux.

- Run a counter that records its PID and produces more output than a pipe can
  hold. Kill SSH, wait for a known marker, then attach from a fresh login.
  Check the same PID, continued progress and interactive input.
- Feed recorded terminal fixtures to a candidate Rust terminal emulator and
  an uninterrupted xterm.js reference. Restore a fresh xterm.js from a snapshot,
  continue the stream, and compare cells, styles, cursor, scrollback and modes.
  Exercise alternate screen, full-screen redraws, wide characters, split UTF-8
  and escape sequences, resize and returning to the shell.
- Run a real coding agent through disconnect, a prompt while offline and
  reconnect. Verify typing, paste and interrupt. Test full logout on Linux
  and macOS, including hosts that clean up user processes at logout.

**Decision gate** — Choose the emulator and snapshot format only after these
tests. Record unsupported sequences, memory per idle and busy session, first
usable screen time and input latency against tmux. If host policy kills the
owner, report that persistence is unavailable there. Keep tmux available where
it already works.

### 2. Harden the owner and attachment protocol

- Use an owner-only runtime directory and socket, validate IDs and peer UID,
  and serialize creation per terminal. Discover live owners by handshake.
  Reclaim stale sockets under the same lock only after confirming owner death.
  Keep terminal contents in bounded memory and out of logs.
- Negotiate protocol versions. Support list, create, attach, input, resize,
  detach, stop and exit status. Pair the stable terminal ID with a unique run
  ID so a delayed stop cannot kill a replacement. Reconcile an ambiguous start
  by ID before retrying. Never replay unacknowledged keystrokes.
- Sequence output and resizes. Capture a coherent snapshot at a sequence
  boundary and queue later events before sending it. Resume with the next
  event. Preserve incomplete parser state or defer snapshotting to a safe
  boundary. Bound frame sizes, history and per-viewer queues. Disconnect a
  stalled viewer and resnapshot on reconnect without blocking the child.
- Make the owner the sole responder to terminal queries, including while
  detached. Suppress duplicate client replies. Restore display state without
  replaying clipboard writes, alerts, hooks or commands. Reuse status and
  resume parsing from the proxy before removing tmux-specific wrapping.
- Preserve concurrent phone and desktop viewing. Use the most recently active
  viewer's dimensions and retain the last size while detached. Test conflicting
  resizes, abrupt client loss, shell exit, explicit stop and child cleanup.

### 3. Integrate desktop with a per-host fallback

Add a native backend beside tmux in the [managed terminal lifecycle](../src/main/services/managed-remote-terminal-lifecycle/lifecycle.ts).
Route launch, enumeration, attachment and stop through it. Keep current
workspace IDs, shell setup, environment, cwd and agent presets. Carry framed
bytes through pipes in Electron main and restore the renderer before accepting
input. Leave local PTYs alone.

Teach [SSH recovery](../src/main/services/workspace/ssh-sessions.ts) to distinguish
a missing run from an unreachable host or incompatible owner. On wake or app
restart, discover first and attach to the existing run. Exercise repeated
network drops during launch, attach and stop. Assert one agent, no repeated
input and no false exit or completion notification.

### 4. Remove remaining runtime dependencies

- Replace the hidden tmux session in [companion startup](../src/main/services/remote-companion.service.ts)
  with detached observer startup and a per-installation lock. Update
  [lifecycle discovery](../native/src/lifecycle.rs) to track both backends.
  Restart and upgrade the observer while an agent runs.
- Route [phone attachment](../native/src/remote_control/terminal.rs), host-side
  workspace actions, offline CLI launches and automation through the same
  session API. Preserve phone authentication and capability checks. Test
  desktop asleep, phone-only launch, then desktop adoption.
- Check workspace sync, hook routing across installations, attention state,
  resume reports, queued commands, process accounting, keep-awake and preview
  port discovery. Replace tmux metadata lookups with owner metadata. Provide
  a documented SSH command for manual listing and attachment before retiring
  the tmux escape hatch.

### 5. Roll out without interrupting existing work

Persist backend and run identity alongside the shared terminal record. Treat
legacy records as tmux candidates and reconcile against both live inventories.
Never infer death from a failed probe. Block conflicting launches if inventories
disagree. Test older desktop versions against the manifest before enabling
native launches on shared hosts. If older clients could prune or duplicate
native sessions, keep those hosts on legacy tmux until all clients are compatible.

Use the selected backend for new sessions only. Existing tmux sessions finish in place. Switching
back changes future launches and keeps both attach paths available. Never start
a tmux replacement after an ambiguous native launch. Retain compatible attach
helpers for older live owners across upgrades.

Before removing the fallback, run the SSH integration suite with tmux absent,
with both backends active, and through an upgrade and rollback. Test Linux
and macOS hosts from Linux, macOS and Windows desktops. Compare sustained
output, memory limits and reconnect latency with the baseline from step 1.
Run `npm run verify` and capture before and after built-app screenshots for
UI changes. Update host prerequisites, troubleshooting, security documentation
and the companion and phone architecture decisions. Retire legacy code in a
separate release only after the compatibility window and migration guidance
are defined.

## Testing the native owner

The [owner](../native/src/remote_pty/mod.rs) is a companion role.
Run from the repository root on Linux or macOS with Node dependencies installed.
The screen fixture command is available in debug builds only.

```sh
(cd native && cargo build --locked && cargo test --locked --test remote_pty)
node native/examples/remote_pty/check.mjs
```

The check compares a restored xterm.js with an uninterrupted one before and
after more output arrives. It then kills an attachment, lets Bash produce
400,000 lines, reconnects at a different size, checks the PID and terminal
dimensions, interrupts a foreground command and stops the session.

To exercise SSH, put a build for the host at `~/komla` on a disposable
test host with Bash and `seq`. Pass the check an executable wrapper that
uses a configured SSH alias. Each invocation needs a fresh connection so
the test can drop it. The check only passes simple arguments without spaces.

```sh
#!/bin/sh
exec ssh -T -o BatchMode=yes -o ControlPath=none test-host ./komla "$@"
```

```sh
node native/examples/remote_pty/check.mjs native/target/debug/komla ./ssh-wrapper
```

### Session commands

Run `komla __remote-pty` with one of these argument lists on the SSH host.
Use disposable sessions while testing. The desktop does not manage them yet.

| Arguments | Result |
| --- | --- |
| `start ID PROGRAM [ARG...]` | Start a new owner and print JSON with version, id, run and child pid. A duplicate ID fails. |
| `inspect ID` | Read the live owner's handshake. After a lost start reply, inspect before retrying. |
| `list` | Return a JSON array of owners for this Unix user. A failed inventory is inconclusive. |
| `stream ID RUN [COLS ROWS]` | Open the framed protocol over SSH without allocating another PTY. |
| `attach ID RUN [COLS ROWS]` | Raw byte adapter for the test harness. Connect to a fresh emulator with raw input. |
| `join ID` | Join interactively with `ssh -t`. Ctrl+] detaches this viewer. |
| `search ID` | Read a literal UTF-8 query from stdin, up to 4096 bytes. Print matching lines in order as JSON. |
| `stop ID RUN` | Terminate the shell group and foreground job, reap the child and release the socket. |

An ID has 1–64 ASCII letters, digits, hyphens or underscores. Every launch
generates a fresh 128-bit run ID. Both ends check the peer UID. The private
directory holds a socket and a lock file per ID. Empty lock files remain so
concurrent starters always lock the same inode. A version mismatch fails
before attach or stop. No session output goes to a log or disk.

### Stream version 1

Use a dedicated `ssh -T` connection. The helper handles the local socket
handshake. Each frame starts with the big-endian unsigned 32-bit length of
the remaining bytes, then a one-byte kind. Server frames also carry a
big-endian unsigned 64-bit sequence after the kind. Dimensions are two
big-endian unsigned 16-bit integers, columns first. Defaults are 80×24.
The accepted range is 2–400 columns and 2–200 rows.

| Direction | Kind | Payload |
| --- | --- | --- |
| Client | 3 | User input bytes |
| Client | 4 | New viewer dimensions |
| Client | 5 | Empty payload to detach |
| Server | 17 | Snapshot dimensions followed by terminal bytes |
| Server | 18 | Live terminal bytes |
| Server | 19 | New PTY dimensions |
| Server | 20 | Signed big-endian 32-bit exit code, using 128 plus signal for a signal exit |

The snapshot is first. Apply each later event once in sequence. A gap or
EOF without an exit frame means the client must check the owner and get a
fresh snapshot. Never resend input after a connection loss. Each input or
resize makes that viewer's dimensions active. Disconnects retain the last
size. There are up to 16 viewers. Requests are capped at 64 KiB, responses
at 8 MiB and live output queues at 1 MiB per viewer. A stalled viewer loses
its attachment while the PTY continues draining.

The owner answers cursor position, status, primary and secondary device
attributes and OSC 7501 queries even when detached. A renderer must send
only user input and suppress its own automatic replies to those queries.
The owner reuses the proxy's status parsing and signed resume relay. A new
viewer receives ongoing status and resume state before the screen bytes.

### First experiment results on Linux

- Passed locally and over OpenSSH on a Debian 13 container with tmux removed.
  Claude Code kept the same PID through two forced disconnects. Its theme
  picker restored the selected row and accepted arrow keys after reconnect.
  The container had no signed-in agent, so an active coding turn remains untested.
- Five loopback logins to an idle Bash session gave median times to first
  prompt of 106 ms with the debug example and 115 ms with tmux. A shell echo
  round trip took about 0.8 ms on both. Detached resident memory was about
  2.9 MiB for one owner and 8.3 MiB for the shared tmux server with one
  session. These measurements do not predict multi-session performance.
- The owner uses avt for screen state and vte for bracketed paste, mouse
  tracking, mouse encoding and focus reports across reconnects. The comparison covers visible text and selected
  cell attributes, modes and cursor coordinates. It ignores trailing spaces.
  Reconnect restores up to 2,000 primary rows, including history behind the
  alternate screen. The newest complete rows fit within 512 KiB of encoded
  history. Replay preserves SGR styles, soft wraps and bounded OSC 8 links
  (up to 256 recent destinations). The SSH check forces five more transport drops
  after the output flood and checks the shell PID after each reconnect.
- While detached, the owner answers DEC private mode queries for cursor keys,
  cursor visibility, mouse tracking and encoding, focus and bracketed paste.
  It reports unrecognized modes as unknown. Attached viewers handle these
  queries themselves.
- In a loopback Linux SSH test, signed-in Claude Code and Codex each kept
  their PID, draft text and mouse reporting through three forced disconnects.
  Three more trials dropped launch and stop replies before delivery. A fresh
  inventory confirmed the run after launch and its absence after stop.
  Both TUIs also recovered completed turns from local streaming test endpoints after three disconnects each. Container SSH disconnects
  do not test hosts that terminate user processes on logout.

### Desktop terminal capabilities

New native sessions advertise `TERM_PROGRAM=Komla-kitty` for Codex image
previews and retain `TERM=xterm-256color`. Live Kitty uploads reach the
desktop. The owner caches up to 32 direct PNGs within 2 MiB of base64
data shared by both buffers. Reconnection rebuilds virtual placements and
visible cursor-anchored images with explicit cell dimensions. Evicted images
and anchors scrolled off the screen need a fresh upload. A resize that
reflows text can move a cursor anchor relative to the surrounding text.
Replayed uploads use generated headers, never the original command bytes.

Live OSC 52 writes from the focused native terminal in the focused window
can copy text. Clipboard reads are ignored. Restoring scrollback does not
repeat historical clipboard writes. If a full-screen application enables
mouse tracking, the restored terminal forwards wheel events to it. Without
mouse tracking, scrolling up shows a plain-text view of primary history
above the current screen. Scroll to the bottom or press Escape to return.
The terminal cannot recover an application's private transcript from a
screen it has already overwritten.

Use **Host** next to a search query to search the owner's retained lines
including the primary buffer behind a full-screen application. The query goes
over stdin only on request. Results appear newest first. Ordinary Find stays
local. The SSH tooltip offers an attach command for a second terminal. The
external terminal controls its own escape handling and clipboard policies.

Existing owners keep the version that started them. Use a new native tab
when checking a companion update.

### Protocol checks on Linux

The [native integration tests](../native/tests/remote_pty.rs) exercise duplicate
starts, stale stops after replacement, simultaneous viewers, resize ordering,
explicit detach, shell exit status, query replies, malformed input, a stalled
viewer during 4 MiB of output and a child that ignores hangup.

In a separate Debian 13 SSH run without tmux, six clients raced to start the
same ID and exactly one succeeded. Two SSH clients received the same output
and resize events. Dropping one left the other connected. A delayed stop
failed against a replacement run. A working status survived reconnect and
cleared after interrupting the foreground job. The inventory was empty after
cleanup.

### Desktop checks on Linux

The [desktop adapter](../src/main/services/native-pty.ts) uses a dedicated
SSH pipe for each attachment. New native terminal IDs carry an `npty_`
prefix through saved layouts and workspace sync. Changing the host preference
does not move any existing sessions. Reconnect looks up the current run.
A missing run or a failed lookup never triggers a new launch. A lost start
reply triggers one inventory check without resubmitting the command.

The [Docker SSH test](../tests/integration/ssh-workspace/container-ssh-workspace.test.ts)
checks cwd, workspace environment, discovery, resize, reconnection after
opt-out and explicit stop. In a separate built Electron run against Debian 13,
a shell finished a command while the host was disconnected. After reconnect,
the output appeared in the snapshot and the shell still reported the same PID.
Quitting Electron mid-command and reopening the workspace with the same profile
also reattached automatically to the original shell.

Remaining checks include disconnects during hosted model inference and a
full macOS user logout. Native host setup and the observer work without tmux. Each installation holds an exclusive
observer lock. A workspace change reloads in place. A new endpoint or
binary changes the runtime hash, so the previous observer releases its lock
before its replacement starts. Switching back to tmux also waits for this
handoff. Terminal owners continue independently.

### Phone viewers and dev server discovery

The native phone service binds to loopback and signals readiness after it
opens the listener. A private per-installation lock prevents duplicate
listeners. Replacing or removing the runtime marker ends the previous process
and its connections. Stopping waits for lock release. Switching to tmux
stops the detached service before starting a managed phone session.

The authenticated host phone service attaches to the owner through its private
Unix socket. Workspace membership still determines which tabs a phone can open.
New phone tabs follow the host preference. Old tabs keep their backend. A
disconnect releases the viewer and an explicit close stops the selected run.

The SSH port scan collects native shell PIDs and tmux pane PIDs in one
snapshot. The detector follows process descendants and probes listening
ports even if no viewer is attached and no URL was printed.

## Desktop stream recovery

A new owner advertises `resync` in its version 1 handshake. The desktop's
`follow` helper requests a recoverable attachment only when the owner supports
it. Older owners continue using the original attachment protocol until their
process exits. The original `stream`, unframed attachments and phone readers
still require contiguous events.

When a recoverable viewer exceeds the 1 MiB output queue, the owner finishes
sending its queued frames and keeps updating the screen without queuing more
events for that viewer. It sends a replacement snapshot at the current sequence
once the queue drains. Only this event can advance past a gap. The desktop
discards incomplete UTF-8, cancels any unfinished escape, resets the screen
and resumes at the next sequence. It never replays input. A slow viewer may
lose intermediate lines outside the retained history. Save complete logs on
the host when needed.

A reconnect selects the current owner on the same socket used to subscribe.
Normal starts use `ensure` to check the requested ID before creating an owner.
The desktop pins the resulting attachment, explicit stops and replacements
to their run IDs. See the [SSH benchmark](PERFORMANCE-DIAGNOSTICS.md#native-remote-terminals)
for measurements.

On exit the owner unregisters the session and flushes viewers concurrently.
Recoverable viewers have a shared three-second deadline so a paused desktop
can receive the last snapshot and exit code. A viewer stalled beyond that
deadline can still miss the exit.
