import { describe, it, expect, vi, beforeEach } from 'vitest';

import { mockApp } from '../../mocks/electron';

const distribution = vi.hoisted(() => vi.fn(() => 'official'));
vi.mock('../../../src/main/lib/build-info', () => ({ getBuildDistribution: distribution }));

const getConfig = vi.fn(() => ({ errorReportingEnabled: true }));
const getActive = vi.fn(() => ({ name: 'Claude Code', isBuiltin: false }));

const appMock = mockApp({
  isPackaged: true,
  getVersion: vi.fn(() => '9.9.9'),
});

const sentry = vi.hoisted(() => ({
  init: vi.fn(),
  captureException: vi.fn(),
  addBreadcrumb: vi.fn(),
  flush: vi.fn(async () => true),
  IPCMode: { Classic: 1 },
  electronContextIntegration: vi.fn(() => ({ name: 'ElectronContext' })),
  nodeContextIntegration: vi.fn(() => ({ name: 'Context' })),
  electronBreadcrumbsIntegration: vi.fn(() => ({
    name: 'ElectronBreadcrumbs',
  })),
  linkedErrorsIntegration: vi.fn(() => ({ name: 'LinkedErrors' })),
  normalizePathsIntegration: vi.fn(() => ({ name: 'NormalizePaths' })),
  makeElectronTransport: vi.fn(),
}));

const originalFork = vi.fn();
const utilityProcess = vi.hoisted(() => ({ fork: (() => {}) as unknown }));
const apiUrls = vi.hoisted(() => ({ API_BASE_URL: 'https://komla.dev' }));

vi.mock('@sentry/electron/main', () => sentry);

vi.mock('electron', () => ({
  app: appMock,
  utilityProcess,
}));

vi.mock('../../../src/main/lib/api-urls', () => apiUrls);

vi.mock('../../../src/main/services/config.service', () => ({
  configService: {
    get: getConfig,
  },
}));

vi.mock('../../../src/main/services/agent-preset.service', () => ({
  BUILTIN_PRESETS: [{ name: 'Claude Code' }],
  agentPresetService: {
    getActive,
  },
}));

/** The service, started as the app starts it. */
async function load() {
  const service = await import('../../../src/main/services/error-reporting.service');
  await service.initErrorReporting();
  return service;
}

describe('ErrorReportingService', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    appMock.isPackaged = true;
    getConfig.mockReturnValue({ errorReportingEnabled: true });
    getActive.mockReturnValue({ name: 'Claude Code', isBuiltin: false });
    apiUrls.API_BASE_URL = 'https://komla.dev';
    utilityProcess.fork = originalFork;
    vi.unstubAllEnvs();
  });

  it('skips reporting when DO_NOT_TRACK is set', async () => {
    vi.stubEnv('DO_NOT_TRACK', '1');

    const { errorReportingService } = await load();
    await errorReportingService.report(new Error('boom'), 'uncaughtException');

    expect(sentry.captureException).not.toHaveBeenCalled();
  });

  it('reports a custom agent preset as Custom', async () => {
    getActive.mockReturnValue({ name: 'acme-internal-bot', isBuiltin: false });

    const { errorReportingService } = await load();
    await errorReportingService.report(new Error('boom'), 'uncaughtException');

    expect(sentry.captureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        tags: { type: 'uncaughtException', agent: 'Custom' },
      })
    );
  });

  it('skips transient network errors', async () => {
    const { errorReportingService } = await load();

    await errorReportingService.report(new Error('net::ERR_CONNECTION_RESET'), 'uncaughtException');
    await errorReportingService.report(
      new Error('net::ERR_INTERNET_DISCONNECTED'),
      'uncaughtException'
    );
    await errorReportingService.report(
      new Error('net::ERR_CONNECTION_TIMED_OUT'),
      'unhandledRejection'
    );

    expect(sentry.captureException).not.toHaveBeenCalled();
  });

  it('says whether it handed the error to the SDK, so a crash only waits for a report it made', async () => {
    const { errorReportingService } = await load();

    await expect(
      errorReportingService.report(new Error('sent'), 'uncaughtException')
    ).resolves.toBe(true);
    getConfig.mockReturnValue({ errorReportingEnabled: false });
    await expect(
      errorReportingService.report(new Error('opted out'), 'uncaughtException')
    ).resolves.toBe(false);
  });

  it('skips reporting when user opts out', async () => {
    getConfig.mockReturnValue({ errorReportingEnabled: false });

    const { errorReportingService } = await load();
    await errorReportingService.report(new Error('boom'), 'uncaughtException');

    expect(sentry.captureException).not.toHaveBeenCalled();
  });

  it('skips reporting in development mode', async () => {
    appMock.isPackaged = false;

    const { errorReportingService } = await load();
    await errorReportingService.report(new Error('boom'), 'uncaughtException');

    expect(sentry.captureException).not.toHaveBeenCalled();
  });

  it('captures the error with its level, type and allowlisted context keys only', async () => {
    const { errorReportingService } = await load();
    const error = new Error('boom');

    await errorReportingService.report(error, 'uncaughtException', {
      type: 'renderer',
      origin: 'workspace:open',
      channel: 'pty:resize',
      service: 'workspace-service',
      componentStack: '<Stack />',
      processType: 'Utility',
      reason: 'crashed',
      exitCode: 134,
      token: 'secret-token',
      path: '/Users/private',
    });

    expect(sentry.captureException).toHaveBeenCalledWith(error, {
      level: 'fatal',
      tags: { type: 'uncaughtException', agent: 'Claude Code' },
      contexts: {
        report: {
          type: 'renderer',
          origin: 'workspace:open',
          channel: 'pty:resize',
          componentStack: '<Stack />',
          processType: 'Utility',
          reason: 'crashed',
          exitCode: 134,
        },
      },
    });
  });

  it('reports only crashes as fatal, not errors the app survives', async () => {
    const { errorReportingService } = await load();

    await errorReportingService.report(new Error('main crash'), 'uncaughtException', {
      origin: 'uncaughtException',
    });
    await errorReportingService.report(new Error('gone'), 'processGone', { reason: 'crashed' });
    await errorReportingService.report(new Error('renderer onerror'), 'uncaughtException');
    await errorReportingService.report(new Error('ipc listener'), 'uncaughtException', {
      channel: 'pty:resize',
    });
    await errorReportingService.report(new Error('a'), 'errorBoundary');
    await errorReportingService.report(new Error('b'), 'unhandledRejection');

    expect(sentry.captureException.mock.calls.map(([, hint]) => hint.level)).toEqual([
      'fatal',
      'fatal',
      'error',
      'error',
      'error',
      'error',
    ]);
  });

  it('deduplicates identical errors and rate limits to ten per minute', async () => {
    const { errorReportingService } = await load();

    const duplicate = new Error('duplicate');
    await errorReportingService.report(duplicate, 'uncaughtException');
    await errorReportingService.report(duplicate, 'uncaughtException');

    for (let i = 0; i < 12; i += 1) {
      await errorReportingService.report(new Error(`unique-${i}`), 'uncaughtException');
    }

    expect(sentry.captureException).toHaveBeenCalledTimes(9);
  });

  it('never throws when the SDK does', async () => {
    sentry.captureException.mockImplementationOnce(() => {
      throw new Error('sdk broke');
    });
    sentry.flush.mockRejectedValueOnce(new Error('sdk broke'));

    const { errorReportingService } = await load();

    await expect(
      errorReportingService.report(new Error('boom'), 'uncaughtException')
    ).resolves.toBe(false);
    await expect(errorReportingService.flush(10)).resolves.toBeUndefined();
  });

  describe('initErrorReporting', () => {
    it('never starts the SDK for a packaged build from source', async () => {
      distribution.mockReturnValueOnce('source');
      const { errorReportingService } = await load();
      expect(await errorReportingService.report(new Error('boom'), 'uncaughtException')).toBe(
        false
      );
      expect(sentry.init).not.toHaveBeenCalled();
    });

    it('sends errors only, through the tunnel, as this release', async () => {
      await load();

      expect(sentry.init).toHaveBeenCalledWith(
        expect.objectContaining({
          tunnel: 'https://komla.dev/api/v1/sentry',
          release: 'komla@9.9.9',
          environment: 'production',
          defaultIntegrations: false,
          tracesSampleRate: 0,
          sendClientReports: false,
          dataCollection: { userInfo: false },
          getSessions: expect.any(Function),
          transport: sentry.makeElectronTransport,
          // Neither Classic (1) nor Protocol (2): no sentry-ipc channels for renderers.
          ipcMode: 0,
          dsn: 'https://komla@komla.dev/1',
        })
      );
      expect(sentry.electronBreadcrumbsIntegration).toHaveBeenCalledWith({ webContents: false });
      const options = sentry.init.mock.calls[0][0];
      expect(options.getSessions()).toEqual([]);
      expect(options.integrations.map((i: { name: string }) => i.name)).toEqual([
        'ElectronContext',
        'Context',
        'ElectronBreadcrumbs',
        'LinkedErrors',
        'NormalizePaths',
      ]);
    });

    it('does not start in development or when the environment opts out', async () => {
      appMock.isPackaged = false;
      await load();

      appMock.isPackaged = true;
      vi.stubEnv('KOMLA_TELEMETRY', 'off');
      vi.resetModules();
      await load();

      expect(sentry.init).not.toHaveBeenCalled();
    });

    it("sends breadcrumbs without their data, which holds a window's page URL", async () => {
      await load();
      const { beforeBreadcrumb } = sentry.init.mock.calls[0][0];

      expect(
        beforeBreadcrumb({
          category: 'electron',
          message: 'window.focus',
          data: { id: 1, url: 'http://localhost:3000/admin?session=abc' },
        })
      ).toEqual({ category: 'electron', message: 'window.focus' });
    });

    it("keeps utilityProcess.fork as it was, so a plugin's process gets no port to the SDK", async () => {
      sentry.init.mockImplementationOnce(() => {
        utilityProcess.fork = vi.fn();
      });
      await load();

      expect(sentry.init).toHaveBeenCalled();
      expect(utilityProcess.fork).toBe(originalFork);
    });

    it('does not start when KOMLA_API_URL is not a URL, and still loads', async () => {
      apiUrls.API_BASE_URL = 'komla-dev';
      const { errorReportingService } = await load();
      await errorReportingService.report(new Error('boom'), 'uncaughtException');

      expect(sentry.init).not.toHaveBeenCalled();
      expect(sentry.captureException).not.toHaveBeenCalled();
    });
  });

  describe('prepareEvent', () => {
    it('drops events that did not come from report', async () => {
      const { prepareEvent } = await load();

      expect(prepareEvent({ type: undefined, message: 'from an integration' })).toBeNull();
    });

    it('scrubs every string and removes the user and server name', async () => {
      const { prepareEvent } = await load();

      const event = prepareEvent({
        type: undefined,
        tags: { type: 'uncaughtException' },
        server_name: 'alice-laptop',
        user: { ip_address: '1.2.3.4' },
        exception: {
          values: [
            {
              type: 'Error',
              value: 'failed at /Users/alice/project and C:\\Users\\chris\\repo',
              stacktrace: {
                frames: [{ filename: '/home/bob/work/app.js', lineno: 3 }],
              },
            },
          ],
        },
        breadcrumbs: [{ message: 'push to https://bob:hunter2@github.com/acme/app.git' }],
      });

      expect(event).not.toHaveProperty('server_name');
      expect(event).not.toHaveProperty('user');
      const value = event?.exception?.values?.[0];
      expect(value?.value).toContain('/Users/[REDACTED]');
      expect(value?.value).toContain('C:\\Users\\[REDACTED]');
      expect(value?.stacktrace?.frames?.[0]).toEqual({
        filename: '/home/[REDACTED]/work/app.js',
        lineno: 3,
      });
      expect(event?.breadcrumbs?.[0].message).toBe(
        'push to https://[REDACTED]@github.com/acme/app.git'
      );
    });
  });

  it("prepareEvent leaves the event's own fields alone on a machine named like one", async () => {
    vi.doMock('os', async (importOriginal) => ({
      ...(await importOriginal<typeof import('os')>()),
      hostname: () => 'node',
    }));
    const { prepareEvent } = await import('../../../src/main/services/error-reporting.service');

    const event = prepareEvent({
      type: undefined,
      platform: 'node',
      tags: { type: 'uncaughtException' },
      contexts: { node: { name: 'node' }, report: { reason: 'node crashed' } },
      exception: {
        values: [
          {
            type: 'Error',
            value: 'ssh node failed',
            stacktrace: {
              frames: [{ filename: 'node:internal/process', module: 'node', function: 'node' }],
            },
          },
        ],
      },
      breadcrumbs: [{ category: 'electron', message: 'app.ready', data: { url: 'x' } }],
    });

    expect(event?.platform).toBe('node');
    expect(event?.contexts?.node).toEqual({ name: 'node' });
    expect(event?.contexts?.report).toEqual({ reason: '[HOST] crashed' });
    expect(event?.exception?.values?.[0].value).toBe('ssh [HOST] failed');
    expect(event?.exception?.values?.[0].stacktrace?.frames?.[0]).toMatchObject({
      module: 'node',
      function: 'node',
    });
    expect(event?.breadcrumbs).toEqual([{ category: 'electron', message: 'app.ready' }]);
    vi.doUnmock('os');
  });

  describe('scrubErrorText', () => {
    it('redacts the short macOS hostname but leaves localhost alone', async () => {
      vi.resetModules();
      vi.doMock('os', async (importOriginal) => ({
        ...(await importOriginal<typeof import('os')>()),
        hostname: () => 'Johns-MacBook-Pro.local',
      }));
      const { scrubErrorText } = await import('../../../src/main/services/error-reporting.service');

      expect(scrubErrorText('ssh Johns-MacBook-Pro failed on localhost:3000')).toBe(
        'ssh [HOST] failed on localhost:3000'
      );
      vi.doUnmock('os');
    });

    it('redacts personal data beyond home-directory usernames', async () => {
      const os = await import('os');
      const { scrubErrorText } = await import('../../../src/main/services/error-reporting.service');

      const scrubbed = scrubErrorText(
        [
          `open ${os.homedir()}/secret/file.ts`,
          'C:/Users/dana/repo and D:\\Users\\erin\\repo',
          'push to https://bob:hunter2@github.com/acme/app.git',
          'contact alice.smith+dev@example.co.uk',
          'auth ghp_abcdefghijklmnopqrstuvwxyz0123 and sk-proj-abcdefghijklmnopqrstuv',
          `host ${os.hostname()} down`,
          'installed electron@31.0.0',
        ].join('\n')
      );

      expect(scrubbed).not.toContain(os.homedir());
      expect(scrubbed).toContain('~/secret/file.ts');
      expect(scrubbed).toContain('C:/Users/[REDACTED]/repo');
      expect(scrubbed).toContain('D:\\Users\\[REDACTED]\\repo');
      expect(scrubbed).toContain('https://[REDACTED]@github.com/acme/app.git');
      expect(scrubbed).toContain('contact [EMAIL]');
      expect(scrubbed).toContain('auth [TOKEN] and [TOKEN]');
      if (os.hostname().length >= 3) expect(scrubbed).toContain('host [HOST] down');
      expect(scrubbed).toContain('electron@31.0.0');
    });
  });
});
