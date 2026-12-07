import { EventEmitter } from 'events';

import type { IPty } from 'node-pty';
import { describe, expect, it, vi } from 'vitest';

import { guardPtyInputSocket } from '../../../src/main/lib/pty-socket-guard';

describe('guardPtyInputSocket', () => {
  it('handles transient async write errors like EAGAIN on Windows inSocket without throwing', () => {
    const inSocket = new EventEmitter();
    const ptyProcess = { _agent: { inSocket } } as unknown as IPty;
    const logger = { warn: vi.fn(), error: vi.fn() };

    guardPtyInputSocket(ptyProcess, logger, { terminalId: 'term-1' });

    const err = Object.assign(new Error('write EAGAIN'), { code: 'EAGAIN' });
    expect(() => inSocket.emit('error', err)).not.toThrow();

    expect(logger.warn).toHaveBeenCalledWith('PTY input socket write error', {
      terminalId: 'term-1',
      code: 'EAGAIN',
      message: 'write EAGAIN',
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('logs unexpected inSocket errors at error level without throwing', () => {
    const inSocket = new EventEmitter();
    const ptyProcess = { _agent: { inSocket } } as unknown as IPty;
    const logger = { warn: vi.fn(), error: vi.fn() };

    guardPtyInputSocket(ptyProcess, logger, { terminalId: 'term-2' });

    const err = Object.assign(new Error('write EINVAL'), { code: 'EINVAL' });
    expect(() => inSocket.emit('error', err)).not.toThrow();

    expect(logger.error).toHaveBeenCalledWith('PTY input socket error', {
      terminalId: 'term-2',
      code: 'EINVAL',
      message: 'write EINVAL',
    });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('is a no-op for non-Windows PTYs and idempotent on repeated calls', () => {
    const logger = { warn: vi.fn(), error: vi.fn() };
    expect(() => guardPtyInputSocket({} as IPty, logger, { terminalId: 'unix-1' })).not.toThrow();

    const inSocket = new EventEmitter();
    const ptyProcess = { _agent: { inSocket } } as unknown as IPty;
    guardPtyInputSocket(ptyProcess, logger, { terminalId: 'win-1' });
    guardPtyInputSocket(ptyProcess, logger, { terminalId: 'win-1' });

    expect(inSocket.listenerCount('error')).toBe(1);
  });
});
