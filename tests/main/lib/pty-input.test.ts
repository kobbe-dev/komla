import { closeSync, openSync } from 'fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPtyInput, DirectPtyInput } from '../../../src/main/lib/pty-input';

import type { IPty } from 'node-pty';

function errno(code: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(code);
  error.code = code;
  return error;
}

describe('DirectPtyInput', () => {
  let written: string[];
  let behaviour: Array<number | string>;
  let closed: boolean;
  let onError: ReturnType<typeof vi.fn>;
  let clock: number;
  let input: DirectPtyInput;

  beforeEach(() => {
    vi.useFakeTimers();
    written = [];
    // Each write takes the next behaviour: a byte limit, or an errno code to throw.
    behaviour = [];
    closed = false;
    onError = vi.fn();
    clock = 0;
    const write = ((_fd: number, buffer: Buffer, offset: number, length: number) => {
      const next = behaviour.shift();
      if (typeof next === 'string') throw errno(next);
      const n = Math.min(length, next ?? length);
      written.push(buffer.subarray(offset, offset + n).toString());
      return n;
    }) as never;
    input = new DirectPtyInput(
      7,
      () => closed,
      onError,
      write,
      () => clock
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('writes at once, without waiting for the event loop', () => {
    input.write('ls\r');
    expect(written).toEqual(['ls\r']);
    expect(input.state()).toEqual({ queue: 'empty' });
  });

  it('finishes a partial write and keeps order behind it', () => {
    behaviour = [2];
    input.write('hello');
    input.write(' world');
    expect(written.join('')).toBe('hello world');
  });

  it('retries, with backoff, while the program is not reading, and keeps order', () => {
    behaviour = ['EAGAIN', 'EAGAIN', 'EAGAIN'];
    input.write('a');
    clock = 40;
    input.write('b');
    expect(written).toEqual([]);
    expect(input.state()).toEqual({ queue: 'pending', oldestMs: 40, retries: 1 });

    vi.advanceTimersByTime(0);
    expect(written).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(written).toEqual([]);
    vi.advanceTimersByTime(2);
    expect(written.join('')).toBe('ab');
    expect(input.state()).toEqual({ queue: 'empty' });
  });

  it('yields during a large write instead of holding the main thread', () => {
    const big = 'x'.repeat(600 * 1024);
    input.write(big);
    expect(written.join('').length).toBe(256 * 1024);
    vi.runAllTimers();
    expect(written.map((chunk) => chunk.length)).toEqual([256 * 1024, 256 * 1024, 88 * 1024]);
    expect(written.join('') === big).toBe(true);
  });

  it('never writes once its PTY closed, so a reused descriptor gets nothing', () => {
    behaviour = ['EAGAIN'];
    input.write('a');
    closed = true;
    vi.advanceTimersByTime(20);
    expect(written).toEqual([]);
    expect(() => input.write('b')).toThrow(expect.objectContaining({ code: 'EPIPE' }));
  });

  it('drops queued input and reports an error that no retry can fix', () => {
    behaviour = ['EIO'];
    input.write('a');
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'EIO' }));
    expect(input.state()).toEqual({ queue: 'empty' });
    expect(() => input.write('b')).toThrow(expect.objectContaining({ code: 'EPIPE' }));
  });

  it('refuses input past its limit while its program is not reading', () => {
    behaviour = Array(10).fill('EAGAIN');
    input.write('x'.repeat(16 * 1024 * 1024));
    expect(() => input.write('y')).toThrow(expect.objectContaining({ code: 'ENOBUFS' }));
  });

  it('stops retrying once disposed', () => {
    behaviour = ['EAGAIN'];
    input.write('a');
    input.dispose();
    vi.advanceTimersByTime(20);
    expect(written).toEqual([]);
  });
});

describe('createPtyInput', () => {
  it("leaves node-pty's own write where it has no Unix descriptor, and reads its queue", () => {
    const write = vi.fn();
    const pty = { write, _writeStream: { _writeQueue: [{}] } } as unknown as IPty;
    const input = createPtyInput(pty, vi.fn());
    input.write('a');
    expect(write).toHaveBeenCalledWith('a');
    expect(input.state()).toEqual({ queue: 'pending' });
    expect(createPtyInput({ write } as unknown as IPty, vi.fn()).state()).toEqual({
      queue: 'unknown',
    });
  });

  it.skipIf(process.platform === 'win32')(
    "writes to a Unix PTY's descriptor, bypassing its own write",
    () => {
      // /dev/null stands in for the PTY: it takes every write.
      const fd = openSync('/dev/null', 'w');
      const ptyWrite = vi.fn();
      const pty = { write: ptyWrite, _fd: fd, _socket: { destroyed: false } } as unknown as IPty;
      try {
        createPtyInput(pty, vi.fn()).write('a');
        expect(ptyWrite).not.toHaveBeenCalled();
      } finally {
        closeSync(fd);
      }
    }
  );
});
