import { isNativeTerminal } from '../../shared/lib/native-terminal';
import { shellQuotePosix as quote } from '../../shared/lib/shell-quote';

import { sshConnectionService } from './ssh-connection.service';

import type { NativePtyLaunch } from './native-pty';
import type { SshHost } from '../../shared/types';

interface Owner {
  version: number;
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
async function serialize<T>(host: SshHost, id: string, operation: () => Promise<T>): Promise<T> {
  const name = key(host, id);
  const next = (pending.get(name) ?? Promise.resolve()).catch(() => undefined).then(operation);
  pending.set(name, next);
  try {
    return await next;
  } finally {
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
  background: boolean
): Promise<Set<string>> {
  const targets = ids.filter(isNativeTerminal);
  if (!targets.length) return new Set();
  await Promise.allSettled(
    targets.map((id) => pending.get(key(host, id))).filter((value) => value !== undefined)
  );
  const live = await inventory(host, await helper(host, base), background);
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
  beforeAttach: string
): NativePtyLaunch {
  return {
    hostId: host.id,
    async open(size, signal) {
      const { cli, session } = await serialize(host, id, async () => {
        const cli = await helper(host, base);
        signal.throwIfAborted();
        const current = (await inventory(host, cli)).get(id);
        signal.throwIfAborted();
        if (action === 'reconnect') {
          if (!current) throw new Error('Remote session ended');
          return { cli, session: current };
        }
        if (current) {
          if (action === 'start') return { cli, session: current };
          await stop(host, cli, current);
        }
        signal.throwIfAborted();
        try {
          const reply = await sshConnectionService.runWithInput(
            host,
            'sh -s',
            startScript(cli),
            interactive
          );
          const created = owner(JSON.parse(reply));
          if (created.id !== id) throw new Error('Unexpected terminal ID');
          return { cli, session: created };
        } catch (error) {
          // The SSH reply may have been lost after the program started.
          // Look up that ID once. Never submit the command a second time.
          const existing = (await inventory(host, cli)).get(id);
          if (existing) return { cli, session: existing };
          throw error;
        }
      });
      signal.throwIfAborted();

      const cols = Math.max(2, Math.min(400, size.cols));
      const rows = Math.max(2, Math.min(200, size.rows));
      const command = `exec ${cli} stream ${quote(id)} ${quote(session.run)} ${cols} ${rows}`;
      return sshConnectionService.openTerminalStream(
        host,
        [beforeAttach, command].filter(Boolean).join('\n')
      );
    },
  };
}
