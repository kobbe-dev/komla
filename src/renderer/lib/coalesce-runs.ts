/**
 * Runs `task` one run at a time. Calls made while a run is under way share a single run that
 * starts once it ends: after every one of those calls, so it reads whatever they were made for.
 * Runs start at least `minGapMs` apart, so a stream of calls, as after the computer wakes, leaves
 * time for other work between them; a call after a quiet spell still runs at once.
 */
export function coalesceRuns(task: () => Promise<void>, minGapMs = 0): () => Promise<void> {
  let running: Promise<void> | null = null;
  let next: Promise<void> | null = null;
  let startedAt = Number.NEGATIVE_INFINITY;

  const start = (): Promise<void> => {
    startedAt = performance.now();
    const run = task().finally(() => {
      if (running === run) running = null;
    });
    running = run;
    return run;
  };
  const remainingGap = (): number => startedAt + minGapMs - performance.now();

  return () => {
    if (next) return next;
    if (!running && remainingGap() <= 0) return start();
    next = (running ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const wait = remainingGap();
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        next = null;
        return start();
      });
    return next;
  };
}
