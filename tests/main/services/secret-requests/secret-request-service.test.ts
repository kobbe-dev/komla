import { describe, expect, it, vi } from 'vitest';

import {
  SecretAskError,
  SecretRequestService,
  type SecretRequestDependencies,
} from '../../../../src/main/services/secret-requests/secret-request-service';

import type { SecretRequest } from '../../../../src/shared/types/secret-request';

function setup(overrides: Partial<SecretRequestDependencies> = {}) {
  const files = new Map<string, string>();
  const kept = new Map<string, string>();
  const shown: SecretRequest[][] = [];
  const dependencies: SecretRequestDependencies = {
    publish: (requests) => shown.push(requests),
    waiting: vi.fn(),
    ended: vi.fn(),
    hostName: () => undefined,
    hasProject: () => true,
    gitIgnores: vi.fn(async () => true),
    read: vi.fn(async (_, file) => files.get(file) ?? ''),
    write: vi.fn(async (_, file, contents) => {
      files.set(file, contents);
    }),
    keep: vi.fn(async (_, file, update) => {
      kept.set(file, update(kept.get(file)));
    }),
    ...overrides,
  };
  const service = new SecretRequestService(dependencies);
  /** The request the callout shows, once `ask` has shown it. */
  const shownRequest = async (): Promise<SecretRequest> => {
    await vi.waitFor(() => expect(service.list()).toHaveLength(1));
    return service.list()[0];
  };
  return { service, dependencies, files, kept, shown, shownRequest };
}

describe('SecretRequestService', () => {
  it('has the asking agent need input while the request waits, and not once it ends', async () => {
    const { service, dependencies, shownRequest } = setup();
    const asked = service.ask({ workspaceId: 'ws', file: '.env', terminalId: 't1' });
    const request = await shownRequest();
    expect(dependencies.waiting).toHaveBeenCalledExactlyOnceWith(request, 't1');
    expect(dependencies.ended).not.toHaveBeenCalled();

    await service.answer(request.id, { kind: 'dismiss' });
    await asked;
    expect(dependencies.ended).toHaveBeenCalledExactlyOnceWith(request);
  });

  it('ends the need for input when the agent stops waiting', async () => {
    const { service, dependencies, shownRequest } = setup();
    const stop = new AbortController();
    const asked = service.ask({ workspaceId: 'ws', file: '.env' }, stop.signal);
    const request = await shownRequest();
    expect(dependencies.waiting).toHaveBeenCalledWith(request, undefined);

    stop.abort();
    await expect(asked).resolves.toEqual({ outcome: 'ended' });
    expect(dependencies.ended).toHaveBeenCalledExactlyOnceWith(request);
  });

  it('shows the request, then sets the name in the dotenv file the user saved it to', async () => {
    const { service, files, kept, shown, shownRequest } = setup();
    files.set('.env', 'NODE_ENV=development\nAPI_KEY=old\n');
    const asked = service.ask({
      workspaceId: 'ws',
      name: 'API_KEY',
      file: '.env',
      reason: 'Run the tests',
      asker: 'Claude',
    });
    const request = await shownRequest();
    expect(request).toMatchObject({
      workspaceId: 'ws',
      name: 'API_KEY',
      file: '.env',
      reason: 'Run the tests',
      asker: 'Claude',
      canKeep: true,
    });
    expect(request.notIgnored).toBeUndefined();

    await expect(
      service.answer(request.id, { kind: 'save', value: 'sk_test_1', keep: false })
    ).resolves.toEqual({});
    await expect(asked).resolves.toEqual({ outcome: 'saved', kept: false });
    expect(files.get('.env')).toBe('NODE_ENV=development\nAPI_KEY=sk_test_1\n');
    expect(kept.size).toBe(0);
    expect(service.list()).toEqual([]);
    expect(shown.at(-1)).toEqual([]);
  });

  it('writes the value as the whole file without a name', async () => {
    const { service, files, dependencies, shownRequest } = setup();
    const asked = service.ask({ workspaceId: 'ws', file: 'secrets/gcp.json' });
    const request = await shownRequest();
    await service.answer(request.id, { kind: 'save', value: '{"key":1}', keep: false });
    await expect(asked).resolves.toEqual({ outcome: 'saved', kept: false });
    expect(dependencies.read).not.toHaveBeenCalled();
    expect(files.get('secrets/gcp.json')).toBe('{"key":1}');
  });

  it('keeps the value in the project’s Secret file, merged with what it holds', async () => {
    const { service, kept, shownRequest } = setup();
    kept.set('.env', 'OTHER=1\n');
    const asked = service.ask({ workspaceId: 'ws', name: 'API_KEY', file: '.env' });
    const request = await shownRequest();
    await service.answer(request.id, { kind: 'save', value: 'v', keep: true });
    await expect(asked).resolves.toEqual({ outcome: 'saved', kept: true });
    expect(kept.get('.env')).toBe('OTHER=1\nAPI_KEY=v\n');
  });

  it('keeps nothing for a workspace without a project', async () => {
    const { service, kept, shownRequest } = setup({ hasProject: () => false });
    const asked = service.ask({ workspaceId: 'ws', name: 'API_KEY', file: '.env' });
    const request = await shownRequest();
    expect(request.canKeep).toBe(false);
    await service.answer(request.id, { kind: 'save', value: 'v', keep: true });
    await expect(asked).resolves.toEqual({ outcome: 'saved', kept: false });
    expect(kept.size).toBe(0);
  });

  it('marks a file Git would commit, and tells the agent when the user won’t write it', async () => {
    const { service, files, shownRequest } = setup({ gitIgnores: async () => false });
    const asked = service.ask({ workspaceId: 'ws', name: 'API_KEY', file: 'config/dev.env' });
    const request = await shownRequest();
    expect(request.notIgnored).toBe(true);
    await service.answer(request.id, { kind: 'decline-not-ignored' });
    await expect(asked).resolves.toEqual({ outcome: 'declined-not-ignored' });
    expect(files.size).toBe(0);
  });

  it('shows no mark where Git can’t say', async () => {
    const { service, shownRequest } = setup({ gitIgnores: async () => undefined });
    void service.ask({ workspaceId: 'ws', name: 'API_KEY', file: '.env' });
    expect((await shownRequest()).notIgnored).toBeUndefined();
  });

  it('tells the agent the user dismissed it', async () => {
    const { service, files, shownRequest } = setup();
    const asked = service.ask({ workspaceId: 'ws', name: 'API_KEY', file: '.env' });
    await service.answer((await shownRequest()).id, { kind: 'dismiss' });
    await expect(asked).resolves.toEqual({ outcome: 'dismissed' });
    expect(files.size).toBe(0);
  });

  it('ends and hides the request once the caller stops waiting', async () => {
    const { service, shown, shownRequest } = setup();
    const caller = new AbortController();
    const asked = service.ask({ workspaceId: 'ws', name: 'API_KEY', file: '.env' }, caller.signal);
    const request = await shownRequest();
    caller.abort();
    await expect(asked).resolves.toEqual({ outcome: 'ended' });
    expect(shown.at(-1)).toEqual([]);
    await expect(
      service.answer(request.id, { kind: 'save', value: 'v', keep: false })
    ).resolves.toEqual({ error: expect.stringMatching(/stopped waiting/) });
  });

  it('tells the agent the value was written when it stops waiting while Komla writes it', async () => {
    let finishWrite = (): void => {};
    const write = vi.fn<SecretRequestDependencies['write']>(
      () => new Promise<void>((resolve) => (finishWrite = resolve))
    );
    const { service, shownRequest } = setup({ write });
    const caller = new AbortController();
    const asked = service.ask({ workspaceId: 'ws', name: 'API_KEY', file: '.env' }, caller.signal);
    const request = await shownRequest();
    const answered = service.answer(request.id, { kind: 'save', value: 'v', keep: false });
    await vi.waitFor(() => expect(write).toHaveBeenCalled());
    caller.abort();
    finishWrite();
    await expect(answered).resolves.toEqual({});
    await expect(asked).resolves.toEqual({ outcome: 'saved', kept: false });
    expect(service.list()).toEqual([]);
  });

  it('ends the request when the agent stopped waiting and the write then fails', async () => {
    let failWrite = (): void => {};
    const write = vi.fn<SecretRequestDependencies['write']>(
      () => new Promise<void>((_, reject) => (failWrite = () => reject(new Error('Disk full'))))
    );
    const { service, shownRequest } = setup({ write });
    const caller = new AbortController();
    const asked = service.ask({ workspaceId: 'ws', name: 'API_KEY', file: '.env' }, caller.signal);
    const request = await shownRequest();
    const answered = service.answer(request.id, { kind: 'save', value: 'v', keep: false });
    await vi.waitFor(() => expect(write).toHaveBeenCalled());
    caller.abort();
    failWrite();
    await expect(answered).resolves.toEqual({ error: 'Disk full' });
    await expect(asked).resolves.toEqual({ outcome: 'ended' });
    expect(service.list()).toEqual([]);
  });

  it('tells the agent the value was written when only keeping it failed after it stopped waiting', async () => {
    let failKeep = (): void => {};
    const keep = vi.fn<SecretRequestDependencies['keep']>(
      () => new Promise<void>((_, reject) => (failKeep = () => reject(new Error('No keychain'))))
    );
    const { service, files, shownRequest } = setup({ keep });
    const caller = new AbortController();
    const asked = service.ask({ workspaceId: 'ws', name: 'API_KEY', file: '.env' }, caller.signal);
    const request = await shownRequest();
    const answered = service.answer(request.id, { kind: 'save', value: 'v', keep: true });
    await vi.waitFor(() => expect(keep).toHaveBeenCalled());
    caller.abort();
    failKeep();
    await expect(answered).resolves.toEqual({ error: 'No keychain' });
    await expect(asked).resolves.toEqual({ outcome: 'saved', kept: false });
    expect(files.get('.env')).toBe('API_KEY=v\n');
  });

  it('tells the agent the value was written when the user dismisses it after keeping it failed', async () => {
    const keep = vi
      .fn<SecretRequestDependencies['keep']>()
      .mockRejectedValue(new Error('No keychain'));
    const { service, shownRequest } = setup({ keep });
    const asked = service.ask({ workspaceId: 'ws', name: 'API_KEY', file: '.env' });
    const request = await shownRequest();
    await expect(
      service.answer(request.id, { kind: 'save', value: 'v', keep: true })
    ).resolves.toEqual({ error: 'No keychain' });
    await service.answer(request.id, { kind: 'dismiss' });
    await expect(asked).resolves.toEqual({ outcome: 'saved', kept: false });
  });

  it('shows the request when it can’t read the file yet, and says why when the user saves', async () => {
    const read = vi
      .fn<SecretRequestDependencies['read']>()
      .mockRejectedValue(new Error('The SSH host didn’t answer as expected'));
    const { service, shownRequest } = setup({ read });
    void service.ask({ workspaceId: 'ws', name: 'API_KEY', file: '.env' });
    const request = await shownRequest();
    await expect(
      service.answer(request.id, { kind: 'save', value: 'v', keep: false })
    ).resolves.toEqual({ error: 'The SSH host didn’t answer as expected' });
  });

  it('refuses, before showing anything, to set a variable in a link', async () => {
    const { service, shown } = setup({ read: vi.fn(async () => undefined) });
    await expect(service.ask({ workspaceId: 'ws', name: 'API_KEY', file: '.env' })).rejects.toThrow(
      /links to another file/
    );
    expect(shown).toEqual([]);
  });

  it('shows the user why a value can’t be quoted, and writes nothing', async () => {
    const { service, files, shownRequest } = setup();
    void service.ask({ workspaceId: 'ws', name: 'API_KEY', file: '.env' });
    const request = await shownRequest();
    await expect(
      service.answer(request.id, { kind: 'save', value: `it's $x`, keep: true })
    ).resolves.toEqual({ error: expect.stringMatching(/can’t set a value/) });
    expect(files.size).toBe(0);
    expect(service.list()).toHaveLength(1);
  });

  it('leaves the request waiting when writing fails, so the user can try again', async () => {
    const write = vi
      .fn<SecretRequestDependencies['write']>()
      .mockRejectedValueOnce(new Error('Permission denied'))
      .mockResolvedValue(undefined);
    const { service, shownRequest } = setup({ write });
    const asked = service.ask({ workspaceId: 'ws', name: 'API_KEY', file: '.env' });
    const request = await shownRequest();
    await expect(
      service.answer(request.id, { kind: 'save', value: 'v', keep: false })
    ).resolves.toEqual({ error: 'Permission denied' });
    expect(service.list()).toHaveLength(1);
    await expect(
      service.answer(request.id, { kind: 'save', value: 'v', keep: false })
    ).resolves.toEqual({});
    await expect(asked).resolves.toEqual({ outcome: 'saved', kept: false });
  });

  it.each(['../.env', '/etc/passwd', '.git/config', ''])(
    'refuses %j before showing anything',
    async (file) => {
      const { service, shown } = setup();
      await expect(service.ask({ workspaceId: 'ws', name: 'K', file })).rejects.toBeInstanceOf(
        SecretAskError
      );
      expect(shown).toEqual([]);
    }
  );
});
