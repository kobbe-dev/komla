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

Linux under Xvfb, one run per size, one idle local shell per worktree, renderer unrecorded. Times are medians. CPU and memory cover Electron processes. Shared machine load can vary between runs.

| Workspaces | First switch | Repeat switch | Key to shell echo | Idle CPU | Renderer working set | Total working set |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 69.4 ms | 39 ms | 1.9 ms | 0.062% | 473 MiB | 1,125 MiB |
| 20 | 73.4 ms | 83.4 ms | 1.9 ms | 0.037% | 584 MiB | 1,312 MiB |

## Twenty-workspace pass

Target a median below 30 ms from sidebar click to a frame with focus in the destination terminal, on repeat visits with 20 running workspaces.

- [x] 1. Trace switching. The CPU profile showed repeated WebGL disposal and creation after cycling past the 14-context budget. A click on a running single pane now selects it immediately. Starting workspaces, split panes and keyboard navigation retain the early highlight.
- [x] 2. Investigate memory. Hidden terminals already pause drawing. Keep their live shells and scrollback, reuse warm contexts and wait 350 ms before allocating WebGL for a cold terminal when the terminal count exceeds the budget. A short visit draws in the DOM. Promotion refits the pane.
- [x] 3. Profile React. Subscribe to the selected ID in the prompt draft outlet, skip identical shared Git updates and mount file trees only on demand.
- [ ] 4. Repeat on a physical GPU with active agents, including visits longer than 350 ms and a return after two minutes hidden. This host only exposes SwiftShader. The synthetic stream below covers PTY output.

### Twenty-workspace comparison

The [benchmark](PERFORMANCE-DIAGNOSTICS.md#running-workspaces) runs the built app under Linux/Xvfb. It visits each workspace once, then twice more with a 150 ms pause after focus. The streaming run prints ten short lines per second in 19 shells. The last shell stays free for the echo test. All times are in milliseconds. Working sets are in MiB and cover Electron processes, including shared pages that may count twice.

| Build | Streaming shells | Runs | First | Repeat | Repeat p90 | Key to echo | Renderer | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| c1d28bfb | 0 | 2 | 78.4 | 85.35 | 95.6 | 1.8 | 583.5 | 1308.0 |
| Updated | 0 | 3 | 73.2 | 28.1 | 39.1 | 1.8 | 406.0 | 842.0 |
| c1d28bfb | 19 | 2 | 89.7 | 108.7 | 131.8 | 1.8 | 636.5 | 1377.0 |
| Updated | 19 | 2 | 89.55 | 32.5 | 41.5 | 1.4 | 423.0 | 859.0 |

Each column gives the median of the runs' respective statistics. Each run has 40 repeat switches. These are small samples on a shared machine. The memory difference depends on visit length. The updated build used the DOM on short visits and retained one WebGL context after settling, down from 14. A separate 550 ms pause test during verification reached 14 again. Its timings aren't comparable because the tests ran concurrently.

A separate React profile of unminified production builds counted committed renders during 40 repeat switches. Workspace cards went from 560 to 100, the terminal tab bar from 120 to 40 and inline file trees from 500 to zero. Terminal panes stayed at 80, consistent with only the old and new panes updating. These counts include background activity.

The idle repeat medians were 28.1, 41.2 and 27.5 ms. The median of those runs clears 30 ms, but the result varies with load. The streaming medians were 35.7 and 29.3 ms. Improving first visits and testing hardware acceleration remain open.
