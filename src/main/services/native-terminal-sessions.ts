import { isNativeTerminal } from '../../shared/lib/native-terminal';
import { shellQuotePosix as quote } from '../../shared/lib/shell-quote';

import { loginAgentSocket, sshConnectionService } from './ssh-connection.service';

import type { NativePtyLaunch } from './native-pty';
import type { SshHost } from '../../shared/types';

interface Owner {
  version: number;
  passive_viewers?: boolean;
  id: string;
  run: string;
}

function owner(value: unknown): Owner {
  const item = value as Partial<Owner> | null;
  if (
    item?.version !== 1 ||
    typeof item.id !== 'string' ||
    typeof item.run !== 'string' ||
    !/^[0-9a-f]{32}$/.test(item.run)
  ) {
    throw new Error('Invalid native terminal handshake');
  }
  return item as Owner;
}

async function helper(host: SshHost, base: string): Promise<string> {
  const { remoteCompanionService } = await import('./remote-companion.service');
  return quote(await remoteCompanionService.ensureInstalled(host, base)) + ' __remote-pty';
}

const interactive = { purpose: { kind: 'interactive' } } as const;
const key = (host: SshHost, id: string) => JSON.stringify([host.id, id]);

// Serialize creation and explicit stop. Dropping an attachment during a start
// must not allow a subsequent close to miss an owner that is still starting.
const pending = new Map<string, Promise<unknown>>();
// Workspace recovery may ask for many subsets of the same host's inventory.
// Only share concurrent reads. A lifecycle operation invalidates prior reads.
const surveys = new Map<string, Map<string, Promise<Map<string, Owner>>>>();
async function serialize<T>(host: SshHost, id: string, operation: () => Promise<T>): Promise<T> {
  const name = key(host, id);
  const next = (pending.get(name) ?? Promise.resolve()).catch(() => undefined).then(operation);
  pending.set(name, next);
  try {
    return await next;
  } finally {
    surveys.delete(host.id);
    if (pending.get(name) === next) pending.delete(name);
  }
}

async function inventory(
  host: SshHost,
  cli: string,
  background = false
): Promise<Map<string, Owner>> {
  const result = await sshConnectionService.run(host, cli + ' list', {
    purpose: { kind: background ? 'background' : 'interactive' },
    ...(background ? { prompt: false } : {}),
  });
  const entries: unknown = JSON.parse(result);
  if (!Array.isArray(entries)) throw new Error('Invalid native terminal inventory');
  return new Map(
    entries
      .map(owner)
      .filter((item) => isNativeTerminal(item.id))
      .map((item) => [item.id, item])
  );
}

export async function nativeTerminalIds(
  host: SshHost,
  base: string,
  ids: string[],
  background: boolean,
  { foregroundOnly, fresh = false }: { foregroundOnly?: Set<string>; fresh?: boolean } = {}
): Promise<Set<string>> {
  const targets = ids.filter(isNativeTerminal);
  if (!targets.length) return new Set();
  await Promise.allSettled(
    targets.map((id) => pending.get(key(host, id))).filter((value) => value !== undefined)
  );
  // Foreground checks can authorize replacement. They must observe the
  // owner after the request, even if a different check is still in flight.
  if (!background || fresh) {
    const live = await inventory(host, await helper(host, base), background);
    return new Set(targets.filter((id) => live.has(id)));
  }
  const scope = JSON.stringify([host, base]);
  const reads = surveys.get(host.id) ?? new Map<string, Promise<Map<string, Owner>>>();
  surveys.set(host.id, reads);
  let read = reads.get(scope);
  if (!read) {
    read = helper(host, base)
      .then((cli) => inventory(host, cli, background))
      .finally(() => {
        reads.delete(scope);
        if (!reads.size && surveys.get(host.id) === reads) surveys.delete(host.id);
      });
    reads.set(scope, read);
  }
  const live = await read;
  if (foregroundOnly) {
    for (const id of targets) {
      if (live.get(id)?.passive_viewers !== true) foregroundOnly.add(id);
    }
  }
  return new Set(targets.filter((id) => live.has(id)));
}

async function stop(host: SshHost, cli: string, session: Owner): Promise<void> {
  await sshConnectionService.run(
    host,
    `${cli} stop ${quote(session.id)} ${quote(session.run)}`,
    interactive
  );
}

export async function stopNativeTerminals(
  host: SshHost,
  base: string,
  ids?: string[]
): Promise<void> {
  const cli = await helper(host, base);
  const targets = ids ?? [...(await inventory(host, cli)).keys()];
  await Promise.all(
    targets.map((id) =>
      serialize(host, id, async () => {
        const session = (await inventory(host, cli)).get(id);
        if (session) await stop(host, cli, session);
      })
    )
  );
  const remaining = await inventory(host, cli);
  if (targets.some((id) => remaining.has(id)))
    throw new Error('Could not confirm native terminal stopped');
}

export function nativeTerminalLaunch(
  host: SshHost,
  base: string,
  id: string,
  action: 'start' | 'reconnect' | 'replace',
  startScript: (cli: string) => string,
  beforeAttach: string,
  forwardsAgent = false,
  background = false
): NativePtyLaunch {
  return {
    hostId: host.id,
    background,
    action,
    async prepare() {
      try {
        await helper(host, base);
      } catch {
        // SSH failures can include the complete command. Show only recovery advice.
        throw new Error(
          'Could not install or run the Komla companion. Check the SSH connection. Verify that the remote host supports the companion.'
        );
      }
    },
    async open(size, signal) {
      const agent =
        forwardsAgent && process.platform !== 'win32' ? await loginAgentSocket(signal) : undefined;
      const { cli, run } = await serialize(host, id, async () => {
        const cli = await helper(host, base);
        signal.throwIfAborted();
        // Reconnect selects the live run inside the attach helper. A normal
        // start checks for an existing owner in the same call as creation.
        if (action === 'reconnect') return { cli, run: 'current' };
        if (action === 'replace') {
          const current = (await inventory(host, cli)).get(id);
          signal.throwIfAborted();
          if (current) await stop(host, cli, current);
        }
        signal.throwIfAborted();
        try {
          const reply = await sshConnectionService.runWithInput(
            host,
            'sh -s',
            startScript(cli),
            agent === undefined
              ? interactive
              : { ...interactive, terminalAgent: agent, multiplex: false }
          );
          const created = owner(JSON.parse(reply));
          if (created.id !== id) throw new Error('Unexpected terminal ID');
          return { cli, run: created.run };
        } catch (error) {
          // The SSH reply may have been lost after the program started.
          // Look up that ID once. Never submit the command a second time.
          const existing = (await inventory(host, cli)).get(id);
          if (existing) return { cli, run: existing.run };
          throw error;
        }
      });
      signal.throwIfAborted();

      const cols = Math.max(2, Math.min(400, size.cols));
      const rows = Math.max(2, Math.min(200, size.rows));
      const command = `exec ${cli} follow ${quote(id)} ${quote(run)} ${cols} ${rows}`;
      return sshConnectionService.openTerminalStream(
        host,
        [beforeAttach, command].filter(Boolean).join('\n'),
        signal,
        agent,
        background
      );
    },
  };
}
