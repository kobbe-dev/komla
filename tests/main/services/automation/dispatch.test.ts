import { describe, it, expect, vi } from 'vitest';
import { dispatchAutomationGroup } from '../../../../src/main/services/workspace/automation-group';
import type { Terminal, Workspace } from '../../../../src/shared/types';

const commands = ['A', 'B'].map((name) => ({ id: name, name, command: 'echo ' + name }));

describe('automation terminal dispatch', () => {
  it('keeps the setup split before the second agent without waiting for the primary', async () => {
    let release!: (t: Terminal) => void;
    const pending = new Promise<Terminal>((resolve) => {
      release = resolve;
    });
    const order: string[] = [];
    const workspace = {} as Workspace;
    const record = vi.fn(async () => {});
    const done = dispatchAutomationGroup(
      { commands, workspaceId: 'ws', record },
      workspace,
      (name, _, placement) => {
        order.push(name + ' ' + placement);
        return name === 'A' ? pending : ({ id: 'second' } as Terminal);
      },
      vi.fn(),
      (primary) => {
        order.push('setup');
        primary('split-right');
        order.push('split-bottom');
      }
    );
    expect(order).toEqual(['setup', 'A split-right', 'split-bottom', 'B tab']);
    release({ id: 'first' } as Terminal);
    await done;
    expect(workspace.primaryTerminalId).toBe('first');
    expect(record).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])('continues past a failed primary, second fails = %s', async (both) => {
    const workspace = {} as Workspace;
    const record = vi.fn(async () => {});
    const add = vi.fn((name: string) => {
      if (name === 'A') throw new Error('sync');
      if (both) return Promise.reject(new Error('async'));
      return { id: 'second' } as Terminal;
    });
    await dispatchAutomationGroup(
      { commands, workspaceId: 'ws', record },
      workspace,
      add,
      vi.fn(),
      () => {}
    );
    expect(add).toHaveBeenCalledTimes(2);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ id: 'A', error: 'sync' }));
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'B', status: both ? 'failed' : 'launched' })
    );
    expect(workspace.primaryTerminalId).toBe(both ? undefined : 'second');
  });
});
