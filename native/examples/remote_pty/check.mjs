// Run from the repository root after cargo build in native/.
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn, execFileSync } from 'node:child_process';
import headless from '@xterm/headless';

const binary = process.argv[2] ?? 'native/target/debug/komla';
const write = (term, data) => new Promise((resolve) => term.write(data, resolve));

function state(term) {
  const b = term.buffer.active;
  const lines = [];
  for (let i = 0; i < b.length; i++) {
    const line = b.getLine(i);
    const text = line.translateToString(true).trimEnd();
    const cells = [];
    for (let x = 0; x < term.cols; x++) {
      const c = line.getCell(x);
      if (c.getChars().trim() || !c.isBgDefault() || c.isUnderline()) {
        cells.push([
          x,
          c.getChars(),
          c.getWidth(),
          c.getFgColor(),
          c.getBgColor(),
          c.isBold(),
          c.isUnderline(),
        ]);
      }
    }
    lines.push({ text, cells, wrapped: line.isWrapped });
  }
  return { type: b.type, x: b.cursorX, y: b.cursorY, modes: term.modes, lines };
}

async function compare(name, before, after) {
  const reference = new headless.Terminal({
    allowProposedApi: true,
    scrollback: 5000,
  });
  const restored = new headless.Terminal({
    allowProposedApi: true,
    scrollback: 5000,
  });
  const snapshot = execFileSync(binary, ['__remote-pty', 'snapshot'], {
    input: before,
  });
  assert(!snapshot.includes('SECRET'));
  await write(reference, Buffer.from(before));
  await write(restored, snapshot);
  assert.deepEqual(state(restored), state(reference), name);
  await write(reference, Buffer.from(after));
  await write(restored, Buffer.from(after));
  assert.deepEqual(state(restored), state(reference), name + ' continuation');
  reference.dispose();
  restored.dispose();
  console.log('passed', name);
}

await compare('styles and cursor', 'abcdef界\x1b[1;31mred\x1b[3;4H', 'updated');
await compare('RGB and literal text', '\x1b[38;2;0;0;42m38:2:0:0:42m', 'more');
await compare('split UTF-8', Buffer.from([0xe7, 0x95]), Buffer.from([0x8c]));
await compare('partial CSI', 'progress\x1b[32', 'mOK');
await compare('history', 'hello\r\n'.repeat(50), 'next');
await compare(
  'styled and wrapped history',
  '\x1b[1;4;38;2;40;80;120;48;5;123m' +
    '界'.repeat(65) +
    '\x1b[0m\r\n' +
    'x'.repeat(80) +
    '\r\n' +
    'next\r\n'.repeat(650),
  'more'
);
await compare('wrap across viewport', 'w'.repeat(80 * 25 + 3), 'more');
await compare('blank continuation', 'a'.repeat(80) + ' \r\n' + 'x\r\n'.repeat(26), 'more');
await compare(
  'decorated history',
  '\x1b[4m' + 'hi\r\n'.repeat(50) + '\x1b[0m' + 'clean\r\n'.repeat(25),
  'more'
);
await compare('primary history behind alternate screen', 'earlier\r\n'.repeat(60) + 'shell$ \x1b[?1049h\x1b[Happ', '\x1b[?1049lmore');
await compare('alternate screen', 'shell$ \x1b[?1049h\x1b[H\x1b[2Jnew\x1b[?1h', '\x1b[?1049lmore');
await compare(
  'full-screen mouse and focus',
  '\x1b[?1049h\x1b[?1002;1006;1004;2004hprompt',
  '\x1b[?1002;1006;1004;2004l\x1b[?1049l'
);
await compare('clipboard', '\x1b]52;c;SECRET\x07visible', '!');
await compare('paste', '\x1b[?2004hprompt', ' input');
await compare('paste disabled', '\x1b[?2004hprompt\x1b[?2004l', ' input');

// The optional launcher runs the companion over ssh -T. It must exec ssh so
// killing this process really drops the transport.
const launcher = process.argv[3] ?? binary;
const run = (...args) =>
  execFileSync(launcher, ['__remote-pty', ...args], {
    encoding: 'utf8',
    timeout: 10000,
  }).trim();
const id = randomUUID();
const { run: runId } = JSON.parse(run('start', id, 'bash', '--noprofile', '--norc'));

function attach(...dimensions) {
  const child = spawn(launcher, ['__remote-pty', 'attach', id, runId, ...dimensions], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    output = (output + chunk).slice(-65536);
  });
  return {
    child,
    send(text) {
      output = '';
      child.stdin.write(text);
    },
    async wait(pattern) {
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline && child.exitCode === null) {
        const hit = output.match(pattern);
        if (hit) return hit[0];
        await delay(10);
      }
      throw new Error('Missing ' + pattern + ' from attachment');
    },
  };
}

let session;
try {
  assert.equal(JSON.parse(run('inspect', id)).run, runId);
  assert(JSON.parse(run('list')).some((item) => item.run === runId && item.id === id));
  session = attach();
  session.send('echo shell=$$; sleep 1; seq 1 400000; echo ready=$$\n');
  const pid = (await session.wait(/shell=\d+/)).split('=')[1];
  session.child.kill('SIGKILL');
  await once(session.child, 'close');
  await delay(3000);
  session = attach('100', '30');
  await session.wait(new RegExp('ready=' + pid));
  session.send('stty size; echo same=$$\n');
  await session.wait(new RegExp('30 100[\\s\\S]*same=' + pid));
  for (let i = 0; i < 5; i++) {
    session.child.kill('SIGKILL');
    await once(session.child, 'close');
    session = attach('100', '30');
    session.send('echo reconnect' + i + '=$$\n');
    await session.wait(new RegExp('reconnect' + i + '=' + pid));
  }
  session.send('echo sleeping=$$; sleep 60\n');
  await session.wait(new RegExp('sleeping=' + pid));
  session.send('\x03');
  await delay(100);
  session.send('echo awake=$$\n');
  await session.wait(new RegExp('awake=' + pid));
  console.log('passed repeated disconnects, background output, resize, input and interrupt');
} finally {
  run('stop', id, runId);
  session?.child.kill();
}
