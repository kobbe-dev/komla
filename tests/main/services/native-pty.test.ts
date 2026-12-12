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

async function setup() {
  const child = Object.assign(new EventEmitter(), {
    pid: 17,
    stdout: new PassThrough(),
    stdin: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
  });
  const pty = new NativePty(
    { hostId: 'linux', open: async () => child as unknown as ChildProcessWithoutNullStreams },
    80,
    24
  );
  let text = '';
  pty.onData((data) => {
    text += data;
  });
  const exit = vi.fn();
  pty.onExit(exit);
  await new Promise((resolve) => setImmediate(resolve));
  return { pty, child, exit, text: () => text };
}

const size = Buffer.from([0, 80, 0, 24]);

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
