/** @vitest-environment jsdom */
import { Terminal } from '@xterm/xterm';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { KittyGraphicsAddon } from '../../../src/renderer/lib/xterm-kitty-graphics';

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const command = (data: string) => '\x1b_G' + data + '\x1b\\';

function setup() {
  const terminal = new Terminal({ cols: 20, rows: 6, allowProposedApi: true });
  const screen = document.createElement('div');
  screen.className = 'xterm-screen';
  screen.style.width = '160px';
  screen.style.height = '96px';
  const root = document.createElement('div');
  root.appendChild(screen);
  Object.defineProperty(terminal, 'element', { value: root });
  const drawImage = vi.fn();
  const rect = vi.fn();
  const context = {
    drawImage,
    rect,
    clearRect: vi.fn(),
    save: vi.fn(),
    beginPath: vi.fn(),
    clip: vi.fn(),
    fillRect: vi.fn(),
    restore: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D
  );
  const images: HTMLImageElement[] = [];
  vi.stubGlobal(
    'Image',
    class {
      constructor() {
        const image = document.createElement('img');
        Object.defineProperties(image, { naturalWidth: { value: 1 }, naturalHeight: { value: 1 } });
        images.push(image);
        return image;
      }
    }
  );
  let replay = false;
  const graphics = new KittyGraphicsAddon(() => replay);
  terminal.loadAddon(graphics);
  const write = (text: string) =>
    new Promise<void>((resolve) => terminal.write(graphics.translate(text), resolve));
  return {
    terminal,
    write,
    screen,
    images,
    drawImage,
    rect,
    startReplay: () => {
      replay = true;
    },
  };
}

describe('Kitty graphics in xterm', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('answers tmux identification only for live queries', async () => {
    const { terminal, write, startReplay } = setup();
    const input = vi.fn();
    terminal.onData(input);
    await write('\x1b[>q');
    startReplay();
    await write('\x1b[>0q');
    expect(input).toHaveBeenCalledExactlyOnceWith('\x1bP>|kitty(Komla)\x1b\\');
    terminal.dispose();
  });

  it('reassembles split APCs at the cursor and lets Codex move and delete the upload', async () => {
    const { terminal, write, screen, images, drawImage } = setup();
    const data =
      command('a=T,i=42,t=d,f=100,c=2,r=1,C=1,m=1;' + png.slice(0, 40)) +
      command('m=0,q=2;' + png.slice(40));
    await write('\x1b[2;3H' + data.slice(0, 1));
    await write(data.slice(1, 28));
    await write(data.slice(28) + '\x1b[H');
    expect(images[0].src).toBe('data:image/png;base64,' + png);
    images[0].dispatchEvent(new Event('load'));
    expect(drawImage).toHaveBeenCalledWith(images[0], 16, 16, 16, 16);
    await write(command('a=d,d=i,i=42;') + command('a=p,i=42,c=2,r=1,C=1;'));
    images[0].dispatchEvent(new Event('load'));
    expect(drawImage).toHaveBeenLastCalledWith(images[0], 0, 0, 16, 16);
    await write(command('a=d,d=I,i=42;'));
    expect(images[0].hasAttribute('src')).toBe(false);
    terminal.dispose();
    expect(screen.childElementCount).toBe(0);
  });

  it('follows tmux placeholder rows, including a partial redraw and erased cells', async () => {
    const { terminal, write, images, rect, drawImage } = setup();
    const cell = '\u{10eeee}';
    await write(
      command('a=T,i=8388609,U=1,c=4,r=2,f=100;' + png) +
        '\x1b[2J\x1b[3;4H\x1b[38;2;128;0;1m' +
        cell[0]
    );
    await write(cell[1]);
    await write('\u030d' + cell.repeat(3));
    expect(terminal.buffer.active.getLine(2)?.translateToString()).not.toContain(cell);
    images[0].dispatchEvent(new Event('load'));
    expect(rect).toHaveBeenCalledWith(24, 32, 32, 16);
    expect(drawImage).toHaveBeenCalledWith(images[0], 24, 16, 32, 32);
    await write('\x1b[3;4H\x1b[X');
    images[0].dispatchEvent(new Event('load'));
    expect(drawImage).toHaveBeenCalledTimes(1);
    await write('\x1b[3;1H\x1b[2K');
    images[0].dispatchEvent(new Event('load'));
    expect(drawImage).toHaveBeenCalledTimes(1);
    terminal.dispose();
  });

  it('preserves normal images when an alternate screen uses and deletes the same ID', async () => {
    const { terminal, write, images, drawImage } = setup();
    const upload = command('a=T,i=1,f=100,c=2,r=1;' + png);
    await write(upload + '\x1b[?1049h' + upload);
    images[1].dispatchEvent(new Event('load'));
    expect(drawImage).toHaveBeenCalledExactlyOnceWith(images[1], 0, 0, 16, 16);
    await write(command('a=d,d=A;') + '\x1b[?1049l');
    expect(images[1].hasAttribute('src')).toBe(false);
    expect(images[0].hasAttribute('src')).toBe(true);
    images[0].dispatchEvent(new Event('load'));
    expect(drawImage).toHaveBeenLastCalledWith(images[0], 0, 0, 16, 16);
    terminal.dispose();
  });

  it('drops a fragmented upload with padding before its final chunk', async () => {
    const { terminal, write, images } = setup();
    await write(command('a=T,i=1,f=100,c=2,r=1,m=1;' + png) + command('m=0;AAAA'));
    expect(images).toHaveLength(0);
    terminal.dispose();
  });

  it('ignores file transfers, malformed data and excessive decoded dimensions', async () => {
    const { terminal, write, images } = setup();
    for (const input of ['t=f;' + png, 't=d;!!!!', 't=d;iVBORw0KGgoAAAANSUhEUgAA//8AAP//']) {
      await write(command('a=T,i=1,f=100,c=1,r=1,' + input));
    }
    expect(images).toHaveLength(0);
    terminal.dispose();
  });
});
