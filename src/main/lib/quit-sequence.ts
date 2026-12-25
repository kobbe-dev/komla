/** One thing to stop or save at quit. A promise it returns is waited for. */
export type QuitStep = () => unknown;

export interface QuitPhase {
  name: string;
  /**
   * By name, as failures report them. They start together, in the order written, and the next
   * phase starts once all of them have settled.
   */
  steps: Readonly<Record<string, QuitStep>>;
  /** Its steps may well take long, so an ordinary quit waits LONG_PHASE_WAIT_MS for them. */
  mayTakeLong?: boolean;
}

/** Where the app is on its way out. */
export type QuitState =
  | { kind: 'running' }
  /** The user is being asked whether to quit. */
  | { kind: 'confirming' }
  | { kind: 'cleaning-up'; phase: string }
  /** Every phase is over and the app has been told to quit. */
  | { kind: 'done' };

export interface QuitStepFailure {
  phase: string;
  step: string;
  error: unknown;
}

export interface QuitSequence {
  state(): QuitState;
  /** Asks to quit. Only a running app takes it: one already on its way out carries on. */
  request(): void;
  /**
   * Whether a quit Electron is about to do goes ahead now. One before the phases are over waits
   * for them. One asked for again while they run hurries them (see HURRIED_PHASE_MS), so that a
   * step that never settles can't keep the app from quitting.
   */
  letsQuitThrough(): boolean;
  /**
   * The app itself will ask to quit once more while the phases run, which is no reason to hurry.
   * A macOS update does: it closes every window, which starts quitting, then quits again.
   */
  expectQuitFromApp(): void;
  /** The quit the app said it would ask for won't come, as when an update fails to install. */
  forgetQuitFromApp(): void;
}

/**
 * How long the phases may run before they are hurried, besides one that may take long. Quitting normally takes about a second; a
 * step that never settles, such as one waiting on an unreachable SSH host, would otherwise leave
 * the app running with its windows hidden.
 */
export const QUIT_WAIT_MS = 15_000;

/** How long a phase that may take long runs before it is hurried. */
export const LONG_PHASE_WAIT_MS = 60_000;

/** How long after file work was last found running it is asked about again. */
const FILE_WORK_RECHECK_MS = 2_000;

/**
 * How long each phase gets once hurried. Steps still running then are left behind and the next
 * phase starts. Long enough for terminals that ignore their kill to be killed for good, and for
 * remote control to take down its Tailscale route, which gets 5 seconds.
 */
export const HURRIED_PHASE_MS = 7_000;

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as { then?: unknown } | null | undefined)?.then === 'function';
}

/**
 * Quits the app in phases, each over before the next starts, so what must happen in order does.
 * A step that fails is reported and holds nothing up: the rest still run and the app still
 * quits. Phases whose steps are all synchronous run in the turn of the request.
 */
export function createQuitSequence(options: {
  /** Asks the user where quitting would lose something. False keeps the app running. */
  confirm: () => boolean;
  phases: readonly QuitPhase[];
  /**
   * Quits the app, once every phase is over. `clean` is false when a step was left running
   * or file work is stuck, so that something may still be under way.
   */
  quit: (outcome: { clean: boolean }) => void;
  onStepFailed: (failure: QuitStepFailure) => void;
  /**
   * Whether file work still gets done, asked again and again while the phases run. If it doesn't, steps that wait
   * for it never settle, so the phases are hurried.
   */
  fileWorkRuns?: () => Promise<boolean>;
}): QuitSequence {
  let state: QuitState = { kind: 'running' };
  let quitFromAppExpected = false;
  let clean = true;
  let hurried = false;
  /** Starts the time limit of the phase under way. */
  let limitPhase: (() => void) | null = null;

  const hurry = (): void => {
    if (hurried) return;
    hurried = true;
    limitPhase?.();
  };

  const report = (failure: QuitStepFailure): void => {
    try {
      options.onStepFailed(failure);
    } catch {
      // A report that fails holds nothing up either.
    }
  };

  /** Starts the phase's steps. Returns those still under way by name, which never reject. */
  const start = (phase: QuitPhase): Map<string, Promise<void>> => {
    const underWay = new Map<string, Promise<void>>();
    for (const [step, run] of Object.entries(phase.steps)) {
      const failed = (error: unknown): void => report({ phase: phase.name, step, error });
      try {
        const result = run();
        if (isPromiseLike(result)) {
          underWay.set(
            step,
            Promise.resolve(result)
              .then(() => undefined, failed)
              .then(() => void underWay.delete(step))
          );
        }
      } catch (error) {
        failed(error);
      }
    }
    return underWay;
  };

  /** Waits for the steps under way, or once hurried, for as long as a phase then gets. */
  const settle = (phase: QuitPhase, underWay: Map<string, Promise<void>>): Promise<void> =>
    new Promise((resolve) => {
      let limit: ReturnType<typeof setTimeout> | undefined;
      const over = (): void => {
        clearTimeout(limit);
        limitPhase = null;
        resolve();
      };
      limitPhase = () => {
        limit = setTimeout(() => {
          clean = false;
          for (const step of underWay.keys()) {
            report({ phase: phase.name, step, error: new Error('Still running, left behind') });
          }
          over();
        }, HURRIED_PHASE_MS);
      };
      if (hurried) limitPhase();
      void Promise.all(underWay.values()).then(over);
    });

  /** For a quit the app asked for, such as an update to install, which waits less for long phases. */
  let appWait: ReturnType<typeof setTimeout> | undefined;

  /** Hurries the phases if file work gets stuck. Returns a stop that waits for the last check. */
  const watchFileWork = (fileWorkRuns: () => Promise<boolean>): (() => Promise<void>) => {
    let next: ReturnType<typeof setTimeout> | undefined;
    let checked: Promise<void>;
    // One late answer may only mean a busy computer, so it takes two in a row.
    const runsOnSecondThought = async (): Promise<boolean> =>
      (await fileWorkRuns()) || (await fileWorkRuns());
    const check = (): void => {
      checked = runsOnSecondThought().then((runs) => {
        if (runs) {
          next = setTimeout(check, FILE_WORK_RECHECK_MS);
          return;
        }
        clean = false;
        hurry();
      });
    };
    check();
    return async () => {
      await checked;
      clearTimeout(next);
    };
  };

  const cleanUp = async (): Promise<void> => {
    const stopWatching = options.fileWorkRuns && watchFileWork(options.fileWorkRuns);
    let wait: ReturnType<typeof setTimeout> | undefined;
    let waitIsLong = false;
    for (const phase of options.phases) {
      state = { kind: 'cleaning-up', phase: phase.name };
      const long = phase.mayTakeLong === true;
      if (!wait || long || waitIsLong) {
        clearTimeout(wait);
        wait = setTimeout(hurry, long ? LONG_PHASE_WAIT_MS : QUIT_WAIT_MS);
        waitIsLong = long;
      }
      const underWay = start(phase);
      if (underWay.size > 0) await settle(phase, underWay);
    }
    if (stopWatching) await stopWatching();
    clearTimeout(wait);
    clearTimeout(appWait);
    state = { kind: 'done' };
    options.quit({ clean });
  };

  return {
    state: () => state,
    request() {
      if (state.kind !== 'running') return;
      state = { kind: 'confirming' };
      let confirmed = false;
      try {
        confirmed = options.confirm();
      } finally {
        if (!confirmed) {
          state = { kind: 'running' };
          quitFromAppExpected = false;
        }
      }
      if (confirmed) void cleanUp();
    },
    letsQuitThrough() {
      if (state.kind === 'done') return true;
      if (state.kind !== 'cleaning-up') return false;
      if (quitFromAppExpected) {
        quitFromAppExpected = false;
        appWait = setTimeout(hurry, QUIT_WAIT_MS);
      } else {
        hurry();
      }
      return false;
    },
    expectQuitFromApp() {
      quitFromAppExpected = true;
    },
    forgetQuitFromApp() {
      quitFromAppExpected = false;
    },
  };
}
