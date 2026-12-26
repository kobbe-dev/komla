import { homedir, hostname } from 'os';

import { app, utilityProcess } from 'electron';

import { API_BASE_URL } from '../lib/api-urls';
import { getBuildDistribution } from '../lib/build-info';
import { telemetryDisabledByEnv } from '../lib/telemetry-env';

import type * as SentryMain from '@sentry/electron/main';

// Reports are Sentry events sent to the API worker's tunnel, which forwards each one to the
// real DSN it keeps as a secret.
const SENTRY_TUNNEL_PATH = '/api/v1/sentry';

// Loaded only once reporting starts, so a module that only imports this one (and its tests)
// doesn't load the SDK, which needs Electron's main-process modules.
type Sentry = typeof SentryMain;
let sentry: Promise<Sentry | undefined> | undefined;

// Client-side rate limiting: max 10 errors per minute
const MAX_ERRORS_PER_MINUTE = 10;
const RATE_LIMIT_WINDOW_MS = 60_000;

type ErrorType = 'uncaughtException' | 'unhandledRejection' | 'errorBoundary' | 'processGone';

// Only a crash of the main process (its uncaughtException handler passes `origin`) or of
// another process is fatal. The renderer and IPC listeners report errors the app survives as
// uncaughtException too.
function levelOf(type: ErrorType, context?: Record<string, unknown>): SentryMain.SeverityLevel {
  if (type === 'processGone') return 'fatal';
  if (type === 'uncaughtException' && context?.origin !== undefined) return 'fatal';
  return 'error';
}

// Context keys a report may carry; anything else a caller passes is left out.
const SAFE_CONTEXT_KEYS = [
  'type',
  'origin',
  'channel',
  'componentStack',
  'processType',
  'reason',
  'exitCode',
];

// Electron app and window events before an error, by name only.
const MAX_BREADCRUMBS = 50;

// Transient network errors that are not actionable — skip reporting
const TRANSIENT_ERROR_PATTERNS = [
  'net::ERR_CONNECTION_RESET',
  'net::ERR_CONNECTION_REFUSED',
  'net::ERR_CONNECTION_TIMED_OUT',
  'net::ERR_CONNECTION_CLOSED',
  'net::ERR_NETWORK_CHANGED',
  'net::ERR_INTERNET_DISCONNECTED',
  'net::ERR_NAME_NOT_RESOLVED',
  'net::ERR_TIMED_OUT',
];

// Patterns for personal data that can leak into error messages, stacks, and
// component stacks. Order matters: URL credentials before emails, since
// `user:token@host` would otherwise half-match as an email.
const SCRUB_RULES: Array<[RegExp, string]> = [
  [/(\w+:\/\/)[^/\s:@]+(:[^/\s@]*)?@/g, '$1[REDACTED]@'],
  [/[\w.+-]+@[\w-]+(\.[\w-]+)*\.[A-Za-z]{2,}\b/g, '[EMAIL]'],
  [
    /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|sk-[\w-]{20,}|xox[abposr]-[\w-]{10,})/g,
    '[TOKEN]',
  ],
  [/\/Users\/[^/\s]+/g, '/Users/[REDACTED]'],
  [/\/home\/[^/\s]+/g, '/home/[REDACTED]'],
  [/([A-Za-z]:[\\/]+Users[\\/]+)[^\\/\s]+/gi, '$1[REDACTED]'],
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function scrubErrorText(text: string): string {
  let scrubbed = text;
  // Custom home locations (e.g. /var/home/<user>, D:\<user>) aren't covered
  // by the generic rules, so strip this machine's actual home dir and hostname.
  const home = homedir();
  if (home.length > 3) scrubbed = scrubbed.split(home).join('~');
  // Also match the short name: macOS reports `Johns-MacBook.local` but tools
  // often print `Johns-MacBook`. Skip generic names that aren't identifying.
  const host = hostname();
  const shortHost = host.split('.')[0];
  for (const name of new Set([host, shortHost])) {
    if (name.length >= 3 && name.toLowerCase() !== 'localhost') {
      scrubbed = scrubbed.replace(new RegExp(`\\b${escapeRegExp(name)}\\b`, 'gi'), '[HOST]');
    }
  }
  for (const [pattern, replacement] of SCRUB_RULES) {
    scrubbed = scrubbed.replace(pattern, replacement);
  }
  return scrubbed;
}

/** Scrubs every string in a value, in place, and returns it. */
export function scrubDeep<T>(value: T, depth = 0): T {
  if (depth > 20 || value === null || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const item = record[key];
    if (typeof item === 'string') record[key] = scrubErrorText(item);
    else if (typeof item === 'object') scrubDeep(item, depth + 1);
  }
  return value;
}

/**
 * Scrubs an event before it is sent, or drops it if it didn't come from `report`: the SDK
 * captures nothing of its own, and this keeps it that way whatever an integration does.
 * Only the parts that carry the error's own text are scrubbed: the host-name rule would turn
 * fields such as the platform (`node`) or the OS name into `[HOST]` on a machine named that.
 */
export function prepareEvent(event: SentryMain.ErrorEvent): SentryMain.ErrorEvent | null {
  if (!event.tags?.type) return null;
  delete event.server_name;
  delete event.user;
  delete event.request;
  if (event.message) event.message = scrubErrorText(event.message);
  for (const exception of event.exception?.values ?? []) {
    if (exception.value) exception.value = scrubErrorText(exception.value);
    for (const frame of exception.stacktrace?.frames ?? []) {
      if (frame.filename) frame.filename = scrubErrorText(frame.filename);
      if (frame.abs_path) frame.abs_path = scrubErrorText(frame.abs_path);
    }
  }
  for (const breadcrumb of event.breadcrumbs ?? []) {
    delete breadcrumb.data;
    if (breadcrumb.message) breadcrumb.message = scrubErrorText(breadcrumb.message);
  }
  scrubDeep(event.extra);
  scrubDeep(event.contexts?.report);
  return event;
}

/**
 * Starts the Sentry SDK in a packaged app that the environment hasn't opted out. Call it
 * before the app is ready. Whether a report is sent is decided per report, in `report`.
 */
export function initErrorReporting(): Promise<void> {
  if (!app.isPackaged || getBuildDistribution() !== 'official' || telemetryDisabledByEnv())
    return Promise.resolve();
  sentry = import('@sentry/electron/main').then((Sentry) =>
    startSentry(Sentry) ? Sentry : undefined
  );
  return sentry.then(
    () => undefined,
    () => undefined
  );
}

/** Whether it started. */
function startSentry(Sentry: Sentry): boolean {
  let host: string;
  try {
    host = new URL(API_BASE_URL).host;
  } catch {
    return false; // A KOMLA_API_URL that isn't a URL: nowhere to report to.
  }
  // The SDK wraps utilityProcess.fork to hand any utility process a port it would take
  // envelopes from, unchecked. The plugin host runs plugins' code in one, so keep the original.
  const fork = utilityProcess?.fork;
  Sentry.init({
    // Only gives the SDK a valid DSN to build envelopes with: the worker replaces it.
    dsn: `https://komla@${host}/1`,
    tunnel: `${API_BASE_URL}${SENTRY_TUNNEL_PATH}`,
    release: `komla@${app.getVersion()}`,
    environment: host === 'komla.dev' ? 'production' : 'staging',
    // Errors only: no traces, sessions, replays, minidumps, client reports or IP address.
    defaultIntegrations: false,
    integrations: [
      Sentry.electronContextIntegration(),
      Sentry.nodeContextIntegration({
        app: false,
        device: false,
        culture: false,
        cloudResource: false,
      }),
      // App and window events only: a webContents breadcrumb carries the page's URL, such as
      // a dev preview's.
      Sentry.electronBreadcrumbsIntegration({ webContents: false }),
      Sentry.linkedErrorsIntegration(),
      // Paths inside the app become app:///…, so a stack doesn't say where it's installed.
      Sentry.normalizePathsIntegration(),
    ],
    tracesSampleRate: 0,
    sendClientReports: false,
    // Sends now or never: the default transport keeps failed reports on disk and sends them on
    // a later launch, even after the user turned reports off.
    transport: Sentry.makeElectronTransport,
    dataCollection: { userInfo: false },
    maxBreadcrumbs: MAX_BREADCRUMBS,
    // Neither Classic nor Protocol: the SDK registers no sentry-ipc channels, which would take
    // envelopes from any renderer past beforeSend. Renderers report through
    // window.api.reportError instead.
    ipcMode: 0 as SentryMain.IPCMode,
    getSessions: () => [],
    beforeSend: prepareEvent,
    beforeBreadcrumb: (breadcrumb) => {
      // A window event's data holds the window's page URL.
      delete breadcrumb.data;
      if (breadcrumb.message) breadcrumb.message = scrubErrorText(breadcrumb.message);
      return breadcrumb;
    },
  });
  if (utilityProcess && fork) utilityProcess.fork = fork;
  return true;
}

class ErrorReportingService {
  private errorTimestamps: number[] = [];
  private reportedErrors = new Set<string>();

  /** Whether the error was handed to the SDK to send. */
  async report(error: Error, type: ErrorType, context?: Record<string, unknown>): Promise<boolean> {
    // Skip transient network errors — not actionable
    if (this.isTransientNetworkError(error)) return false;

    // Lazy import to avoid circular dependencies
    const { configService } = await import('./config.service');

    // Check opt-out
    const config = configService.get();
    if (config.errorReportingEnabled === false || telemetryDisabledByEnv()) return false;

    // Only report in production
    if (!app.isPackaged) return false;

    // Client-side rate limiting
    if (!this.checkRateLimit()) return false;

    // Dedupe: don't report same error twice in session
    const errorKey = this.hashError(error);
    if (this.reportedErrors.has(errorKey)) return false;
    this.reportedErrors.add(errorKey);

    const { agentPresetService } = await import('./agent-preset.service');
    const { telemetryAgentName } = await import('./telemetry-dimensions');

    try {
      const Sentry = await sentry;
      if (!Sentry) return false;
      Sentry.captureException(error, {
        level: levelOf(type, context),
        tags: {
          type,
          agent: telemetryAgentName(agentPresetService.getActive()),
        },
        contexts: context ? { report: this.safeContext(context) } : undefined,
      });
      return true;
    } catch {
      // Errors in error reporting should never crash the app
      return false;
    }
  }

  /** Waits up to `timeoutMs` for reports still being sent, such as before the app exits. */
  async flush(timeoutMs: number): Promise<void> {
    try {
      await (await sentry)?.flush(timeoutMs);
    } catch {
      // Exiting matters more than the report.
    }
  }

  private isTransientNetworkError(error: Error): boolean {
    return TRANSIENT_ERROR_PATTERNS.some((pattern) => error.message.includes(pattern));
  }

  private checkRateLimit(): boolean {
    const now = Date.now();
    this.errorTimestamps = this.errorTimestamps.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
    if (this.errorTimestamps.length >= MAX_ERRORS_PER_MINUTE) return false;
    this.errorTimestamps.push(now);
    return true;
  }

  private hashError(error: Error): string {
    return `${error.message}:${error.stack?.slice(0, 200) || ''}`;
  }

  // Scrubbed with the rest of the event in prepareEvent.
  private safeContext(context: Record<string, unknown>): Record<string, unknown> {
    const safe: Record<string, unknown> = {};
    for (const key of SAFE_CONTEXT_KEYS) {
      if (key in context) safe[key] = context[key];
    }
    return safe;
  }
}

export const errorReportingService = new ErrorReportingService();
