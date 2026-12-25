import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { expect, it, vi } from 'vitest';

import { NativePty } from '../../../src/main/services/native-pty';

import type { ChildProcessWithoutNullStreams } from 'node:child_process';

function frame(kind: number, seq: number, body: Buffer) {
  const b = Buffer.alloc(13 + body.length);
  b.writeUInt32BE(9 + body.length);
  b[4] = kind;
  b.writeBigUInt64BE(BigInt(seq), 5);
  body.copy(b, 13);
  return b;
}

async function setup(background = false) {
  const child = Object.assign(new EventEmitter(), {
    pid: 17,
    stdout: new PassThrough(),
    stdin: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
  });
  const report = vi.fn();
  const pty = new NativePty(
    {
      hostId: 'linux',
      background,
      open: async () => child as unknown as ChildProcessWithoutNullStreams,
    },
    80,
    24,
    report
  );
  let text = '';
  pty.onData((data) => {
    text += data;
  });
  const exit = vi.fn();
  pty.onExit(exit);
  await new Promise((resolve) => setImmediate(resolve));
  return { pty, child, exit, report, text: () => text };
}

const size = Buffer.from([0, 80, 0, 24]);

it('measures the first snapshot once and distinguishes failed and cancelled attachments', async () => {
  const ok = await setup();
  ok.child.stdout.write(frame(17, 0, Buffer.concat([size, Buffer.from('abc')])));
  ok.child.stdout.write(frame(21, 1, size));
  ok.child.emit('close', 1);
  expect(ok.report).toHaveBeenCalledExactlyOnceWith(expect.any(Number), 3);
  const failed = await setup();
  failed.child.emit('close', 1);
  expect(failed.report).toHaveBeenCalledExactlyOnceWith(expect.any(Number), null);
  const cancelled = await setup();
  cancelled.pty.kill();
  expect(cancelled.report).not.toHaveBeenCalled();
});

it('assembles split frames and UTF-8 across the snapshot boundary, then reports exit once', async () => {
  const { child, pty, exit, text } = await setup();
  const data = Buffer.from('abc界');
  const snapshot = frame(17, 14, Buffer.concat([size, data.subarray(0, 4)]));
  for (const byte of snapshot) child.stdout.write(Buffer.of(byte));
  pty.write('hi');
  pty.resize(100, 30);
  expect(child.stdin.read()).toEqual(
    Buffer.from([0, 0, 0, 3, 3, 104, 105, 0, 0, 0, 5, 4, 0, 100, 0, 30])
  );
  child.stdout.write(
    Buffer.concat([
      frame(18, 15, data.subarray(4)),
      frame(19, 16, size),
      frame(20, 17, Buffer.of(0, 0, 0, 23)),
    ])
  );
  child.emit('close', 0);
  expect(text()).toContain('remote-ready');
  expect(text()).toContain('abc界');
  expect(exit).toHaveBeenCalledExactlyOnceWith({ exitCode: 23 });
});

it('rejects a gap and never forwards output or input after the break', async () => {
  const { pty, child, exit, text } = await setup();
  child.stdout.write(frame(17, 0, size));
  child.stdout.write(frame(18, 2, Buffer.from('skipped')));
  expect(text()).not.toContain('skipped');
  expect(exit).toHaveBeenCalledExactlyOnceWith({ exitCode: 1 });
  expect(() => pty.write('x')).toThrow();
  expect(child.stdin.read()).toBeNull();
});

it('drops an oversized frame before allocating the body', async () => {
  const { child, exit } = await setup();
  child.stdout.write(Buffer.alloc(4, 255));
  expect(child.kill).toHaveBeenCalledOnce();
  expect(exit).toHaveBeenCalledExactlyOnceWith({ exitCode: 1 });
});

it('ends cleanly when the input pipe closes before the initial resize', async () => {
  const { child, pty, exit } = await setup();
  pty.resize(100, 30);
  child.stdin.destroy();
  child.stdout.write(frame(17, 0, size));
  expect(exit).toHaveBeenCalledExactlyOnceWith({ exitCode: 1 });
});

it('handles a resize racing with SSH shutdown after attachment', async () => {
  const { child, pty, exit } = await setup();
  child.stdout.write(frame(17, 0, size));
  child.stdin.destroy();
  pty.resize(100, 30);
  child.emit('close', 1);
  expect(exit).toHaveBeenCalledExactlyOnceWith({ exitCode: 1 });
});

it('resets the screen and decoder at a recovery snapshot without replaying input or startup', async () => {
  const { child, pty, exit, text } = await setup();
  child.stdout.write(frame(17, 1, size));
  pty.write('a');
  child.stdin.read();
  child.stdout.write(frame(18, 2, Buffer.of(0xe7)));
  const screen = Buffer.from('new界');
  child.stdout.write(frame(21, 40, Buffer.concat([size, screen.subarray(0, 4)])));
  child.stdout.write(frame(18, 41, screen.subarray(4)));
  expect(text()).toContain('\x18\x1bcnew界');
  expect(text()).not.toContain('�');
  expect(text().match(/remote-ready/g)).toHaveLength(1);
  expect(child.stdin.read()).toBeNull();
  expect(exit).not.toHaveBeenCalled();
  child.stdout.write(frame(21, 40, size));
  expect(exit).toHaveBeenCalledExactlyOnceWith({ exitCode: 1 });
});

it('coalesces resize bursts and flushes the latest size before input', async () => {
  const { child, pty } = await setup();
  child.stdout.write(frame(17, 1, size));
  vi.useFakeTimers();
  try {
    pty.resize(81, 24);
    pty.resize(82, 24);
    pty.resize(83, 24);
    expect(child.stdin.read()).toEqual(Buffer.from([0, 0, 0, 5, 4, 0, 81, 0, 24]));
    vi.advanceTimersByTime(16);
    expect(child.stdin.read()).toEqual(Buffer.from([0, 0, 0, 5, 4, 0, 83, 0, 24]));
    pty.resize(84, 24);
    pty.write('a');
    expect(child.stdin.read()).toEqual(
      Buffer.from([0, 0, 0, 5, 4, 0, 84, 0, 24, 0, 0, 0, 2, 3, 97])
    );
    pty.resize(85, 24);
    pty.kill();
    vi.runAllTimers();
    expect(child.stdin.read()).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('ignores automatic mode replies until the passive viewer takes input', async () => {
  const { child, pty } = await setup(true);
  child.stdout.write(frame(17, 0, size));
  const reply = '\x1b[?2004;1$y';
  pty.write(reply);
  expect(child.stdin.read()).toBeNull();
  pty.write('a');
  child.stdin.read();
  pty.write(reply);
  expect(child.stdin.read().subarray(5).toString()).toBe(reply);
});
