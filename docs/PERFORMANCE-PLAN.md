# Komla performance work

Work through these in order. Check off each item with evidence from the built app and keep the remaining items visible until all five are complete.

- [ ] **1. Workspace switching.** Measure switching between running terminals, separate first visits from repeat visits, and reduce the work on the way to a usable terminal.
- [ ] **2. Memory use.** Measure what inactive terminals and editors retain. Release unused resources while preserving scrollback, running processes, edits and view state.
- [ ] **3. Background CPU.** Measure idle work, including Git polling and file watching. Avoid redundant work and refresh promptly when the window returns.
- [ ] **4. Lazy loading.** Identify expensive features in the startup path and defer them. Check both launch and first use.
- [ ] **5. Regression checks.** Make idle CPU, memory, typing latency and switching repeatable to measure with 10–20 active workspaces. Record the platform and workload with each comparison.

## Starting point

The first pass shares terminal output delivery, updates timestamps only when their displayed value changes and minifies the production renderer. Initial JavaScript fell from 5.77 MB to 3.10 MB. Ten paired launches on Linux under Xvfb with six stopped workspaces showed no clear startup speedup (median 886 ms before, 873 ms after).

See [Performance diagnostics](PERFORMANCE-DIAGNOSTICS.md) for the diagnostic counters and startup benchmark.
