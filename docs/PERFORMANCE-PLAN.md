# Komla performance work

## First pass

The first pass shares terminal output delivery, updates timestamps only when their displayed value changes and minifies the production renderer. Initial JavaScript fell from 5.77 MB to 3.10 MB. Ten paired launches on Linux under Xvfb with six stopped workspaces showed no clear startup speedup (median 886 ms before, 873 ms after).

## Follow-up checklist

- [x] **1. Workspace switching.** Select an existing layout in the same turn as its workspace and clear the highlighted card with selection. A store test checks for a single selection update. The benchmark waits for the destination terminal to receive focus. Earlier runs accepted focus in any terminal, so they cannot establish a speedup.
- [x] **2. Memory use.** Release a terminal's WebGL renderer after two minutes hidden. Keep the shell and scrollback. Limit unused diff models to six pairs and two million UTF-16 code units in total. Tests with simulated timers and models cover reuse, expiry and active editors. The working sets below give a baseline. Actual GPU savings still need measurement on hardware.
- [x] **3. Background CPU.** Suspend stopped cards' Git polling while hidden. A test covers ten hidden minutes without a poll and a refresh on return. Active file watchers still deliver changes. The five-second idle sample below is too short to capture the five-minute polling interval.
- [x] **4. Lazy loading.** Load Overview and Agent Chat on first use. Initial JavaScript fell from 3,095,101 to 3,022,967 bytes. Both views opened in the built app. With a simulated chat backend, Chromium parsed the chat module only after opening the pane.
- [x] **5. Regression checks.** Run the same switching, shell echo, CPU and memory measurements with 10–20 workspaces. See [the benchmark instructions](PERFORMANCE-DIAGNOSTICS.md#running-workspaces).

## Reference measurements

Linux under Xvfb, one run per size, one idle local shell per worktree, xterm DOM rendering. Times are medians. CPU and memory cover Electron processes. Shared machine load can vary between runs.

| Workspaces | First switch | Repeat switch | Key to shell echo | Idle CPU | Renderer working set | Total working set |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 69.4 ms | 39 ms | 1.9 ms | 0.062% | 473 MiB | 1,125 MiB |
| 20 | 73.4 ms | 83.4 ms | 1.9 ms | 0.037% | 584 MiB | 1,312 MiB |

For the next comparison, repeat with streaming agent output and hardware acceleration. Measure the first switch back after a terminal's WebGL renderer expires.
