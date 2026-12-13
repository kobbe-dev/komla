# Performance Diagnostics

This document describes Komla main-process performance diagnostics.

## Purpose

`DiagnosticsService` emits periodic snapshots to help diagnose sluggishness and long-running instability.

Snapshots include:

- Main process memory (`rss`, heap usage, heap limit, external memory)
- Event loop lag (`p95`, `max`)
- Electron process metrics (`app.getAppMetrics()`), including top memory consumers
- App pressure counters (windows, workspaces, PTYs, watchers, background processes)

## Enable / Disable

- Enabled by default by `npm run dev` and all `dev:sandbox*` commands; set
  `KOMLA_DIAGNOSTICS=0` to explicitly disable for these commands.
- The `preview` and `preview:*` commands explicitly enable diagnostics.
- Otherwise disabled by default; set `KOMLA_DIAGNOSTICS=1` to enable.

## Interval

- Configure with `KOMLA_DIAGNOSTICS_INTERVAL_MS`
- Minimum: `5000` ms
- Default: `30000` ms

Example:

```bash
KOMLA_DIAGNOSTICS=1 KOMLA_DIAGNOSTICS_INTERVAL_MS=10000 npm run preview
```

## Where to Look

Look for `DiagnosticsService` log entries with message:

- `Performance snapshot`

Automatic warnings are logged for:

- Rapid memory growth between snapshots
- High event-loop lag: a high p95, or a single stall of a second or more
- Large PTY output buffers

## Related Files

- `src/main/services/diagnostics.service.ts`
- `src/main/index.ts`

## Startup Time

`npm run startup-time` builds the app, then launches it repeatedly on a seeded sandbox (a
project with six worktree workspaces) and prints the median, minimum, and p90 time from spawning
Electron to each startup milestone, ending with the sidebar's workspace cards drawn. Pass options
after `--`:

```bash
npm run startup-time -- --save-baseline     # builds, then keeps a copy of out/
# change something, then:
npm run startup-time -- --runs 20 --baseline .cache/startup-baseline
```

`--baseline` alternates launches between the two builds, so load from other work on the machine
reaches both alike. It also takes a packaged executable, as `--app` does for the build measured.

`node scripts/measure-startup.mjs --help` lists every option; it measures the existing `out/`
build without rebuilding. On Linux without a display it runs under `xvfb-run`. Timings on a
shared machine are noisy, so compare medians of many runs, and alternate builds when a change is
small.

The main process prints its milestones to stdout with `KOMLA_STARTUP_TIMING=1`
(`src/main/lib/startup-timing.ts`); without it, marking does nothing. The renderer's are read
over the DevTools protocol. `--cpu-profile <dir>` writes a CPU profile of the renderer, and of
the main process when measuring `out/`, for each measured launch; open them in Chrome DevTools'
Performance panel. Profiling slows startup, so read them for where the time goes, not for
timings.

## Running workspaces

Run the built app against fresh local worktrees and shells in the screenshot sandbox.
The first command uses ten workspaces. Set `KOMLA_PERF_WORKSPACES` to an integer from
10 through 20 to change the load.

```bash
npm run app:screenshot -- --steps e2e/app-screenshot/performance.ts
KOMLA_PERF_WORKSPACES=20 npm run app:screenshot -- --steps e2e/app-screenshot/performance.ts
```

Look for the `Komla performance` JSON line. It reports medians and p90s for one first
visit and two repeat visits per workspace, timed from a sidebar click to an animation
frame showing the destination tab with its own terminal focused. Twelve single keys measure
keydown to receipt of the shell echo in the renderer. Painting the echo takes additional
time. The benchmark clears the input without submitting a command.

In the default run, after five idle seconds, the report sums Electron's process CPU readings and working
sets. Shared pages may count more than once. Shell processes and external agents are
outside these totals. Compare several runs on the same machine, display backend and
power settings without concurrent builds. Check `switchRenderers` for the
destination renderer at focus on each visit. The `finalGraphics` block reports the
WebGL device and live context count after the sampling period. Xvfb can run software WebGL through SwiftShader.
A null renderer indicates that
no live WebGL canvas was found. See the [performance plan](PERFORMANCE-PLAN.md)
for reference results.

For a reproducible streaming load, use a shell with Node on its path.

```bash
KOMLA_PERF_STREAM=1 KOMLA_PERF_WORKSPACES=20 npm run app:screenshot -- --steps e2e/app-screenshot/performance.ts
```

This submits a fixed Node command in all but the last sandbox shell. Each prints
ten short lines per second for up to one minute. The benchmark checks for output
from each during the last lap and after CPU sampling, keeps the last shell free for the echo test and
reports CPU under load. This simulates background output. Agent tools, rich terminal
redraws and real GPU costs need separate measurements.

### Longer visits and WebGL retention

On a desktop with GPU acceleration, use the same display and power settings for both builds.

```bash
KOMLA_PERF_LIFECYCLE=1 KOMLA_PERF_STREAM=1 KOMLA_PERF_WORKSPACES=20 npm run app:screenshot -- --steps e2e/app-screenshot/performance.ts
```

This mode waits 550 ms per visit so a terminal can switch to WebGL after 350 ms.
Compare runs with the same `dwellMs`. After the usual measurements it waits another
123 seconds for hidden contexts to expire, then reopens the preceding workspace.
Compare `finalGraphics.webglContexts` with `returnVisit.hidden.webglContexts` and
`returnVisit.after.webglContexts`. The latter includes the reopened terminal after
550 ms. The single `returnVisit.focusMs` sample is separate from the repeat median.
The benchmark takes a snapshot 65 seconds into the wait, allowing the one-minute
synthetic stream to finish. Compare `returnVisit.retained`, `returnVisit.hidden` and
`returnVisit.after`. Check the context counts first. A run with no drop cannot
show the effect of expiry.

Each snapshot includes the total Electron working set, renderer working set and
GPU process working set in MiB. A missing GPU process gives `gpuProcessMiB: null`.
These are host memory readings and include shared pages. They do not measure
video memory. Allocators may keep released pages for reuse. Check the renderer
name before interpreting the results as hardware measurements.

## SSH Local Copy Sync Triggers

`KOMLA_DIAGNOSTICS=1` also enables sync-trigger diagnostics. Rebuild the remote
companion along with the desktop app when testing changes to these diagnostics.

`WorkspaceStatusService` logs whether a reconnect refresh, or a snapshot that
refresh superseded, requested a sync.

Entries for each snapshot and sync request are logged at debug level, so they
also need `LOG_LEVEL=debug`. Desktop `LocalCopyService` entries identify each
request as `prepare`, `remote-change`, `initial-sync`, or `retry`, and show
whether it starts a sync, waits for one, or queues a follow-up.
`WorkspaceStatusService` logs each accepted SSH snapshot's timestamp, state hash,
and `workingTreeChanged` flag.

These entries appear in the development console, or in `logs/komla.log` for
packaged builds.

The setting is also sent to the remote companion. Its tmux pane emits
`[komla-sync ...]` lines containing the workspace ID, timestamp, triggering
watcher event (including paths and event type), classification, watcher reloads,
queue overflows, and emitted snapshot sequence/hash. Events filtered out by the
watcher do not produce trace lines. No file contents are logged.

Inspect the companion's pane on the SSH host, using its installation key:

```bash
tmux -L komla-companion-<installationKey> capture-pane -p -S -1000 -t =komla-companion-<installationKey>
```

The socket/session name and installation key are recorded in the companion's
config under `<remoteBasePath>/helpers/companion/`. With `LOG_LEVEL=debug`,
compare snapshot hashes and timestamps between the remote trace and desktop logs
to identify which events requested transfers. Diagnostics do not change watcher filtering or sync behavior.

## Native remote terminals

The desktop PTY log records the terminal ID, action (start, reconnect or replace),
time in milliseconds from opening the attachment until its first snapshot, and
the snapshot payload size in bytes. Failed attachments log a warning with a
null size. Deliberate cancellations are excluded. These records contain no
terminal text or SSH command. Resource Usage counts each native owner and
its child processes toward the terminal's workspace on the host.

Build the companion for the test host with `cargo build --release --locked` in
`native/`. Put that binary on a disposable Unix SSH host with Bash and key-based
login. Give the benchmark the connection settings and absolute path on that host.

```bash
KOMLA_PERF_SSH_HOST='{"hostname":"dev.example.org","user":"dev","extraSshArgs":["-o","BatchMode=yes"]}' \
KOMLA_PERF_SSH_BINARY=/home/dev/komla \
npx vitest run --config vitest.integration.config.ts --reporter verbose --silent=false tests/integration/native-pty-performance.test.ts
```

The test creates a temporary PTY and measures time to its first marker, five
reattachments and 60 single-byte echoes through the desktop SSH service. It
pauses reading for 300 ms during a 10 MiB burst, checks for the final marker
and verifies input still works. A recovery count of zero means the stream
kept up. Compare runs at the same network delay and load. These measurements
end at the desktop PTY adapter and exclude Electron rendering. The running
workspaces benchmark above measures the local desktop separately.

The desktop can reuse idle native terminal connections when SSH multiplexing
is available and agent forwarding is known to be off. Each connection serves
one live stream at a time and is scoped to the effective SSH configuration. With forwarding, custom control
options or an unknown SSH configuration, expect standalone login times.
