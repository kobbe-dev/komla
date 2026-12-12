import type {
  IBuffer,
  IBufferLine,
  IDisposable,
  IMarker,
  ITerminalAddon,
  Terminal,
} from '@xterm/xterm';

const KITTY_CELL = '\u{10eeee}';
// Keep a one-column marker in the buffer, invisible even before decoding or when
// tmux replays cells without their upload. Visible diacritics can bleed into text above.
const PLACEHOLDER = ' \ufe00';
const ROW_SELECTORS = '\ufe01\ufe02\ufe03\ufe04\ufe05\ufe06';
// Codex limits virtual placements to these first six Kitty row diacritics.
const ROW_MARKS = '\u0305\u030d\u030e\u0310\u0312\u033d';
const MAX_PAYLOAD = 8 * 1024 * 1024;
const MAX_STORAGE = 32 * 1024 * 1024;

type Fields = Record<string, string>;
interface Placement {
  cols: number;
  rows: number;
  anchor?: { marker: IMarker; x: number };
}
interface Picture {
  buffer: IBuffer['type'];
  image: HTMLImageElement;
  bytes: number;
  placement?: Placement;
}

// Codex marks the first column and lets the remaining cells inherit the row.
function placeholderWidth(line: IBufferLine, x: number, id: number, cols: number): number {
  let count = 1;
  while (count < cols) {
    const next = line.getCell(x + count);
    if (next?.getChars() !== PLACEHOLDER || !next.isFgRGB() || next.getFgColor() !== id) break;
    count++;
  }
  return count;
}

// Accept direct PNG uploads only. Check IHDR before giving Chromium any compressed pixels.
function pngCost(data: string): number {
  if (
    !data.startsWith('iVBORw0KGgoAAAANSUhEUg') ||
    data.length < 32 ||
    data.slice(0, 32).includes('=')
  ) {
    return 0;
  }
  const header = new DataView(
    Uint8Array.from(atob(data.slice(0, 32)), (c) => c.charCodeAt(0)).buffer
  );
  const pixels = header.getUint32(16) * header.getUint32(20);
  return pixels ? pixels * 4 + data.length : 0;
}

// A PTY often reports no pixel size. Codex assumes 8×16 cells in that case, while
// our actual line height varies with the font. Fit the raster without stretching.
function drawFitted(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  x: number,
  y: number,
  width: number,
  height: number
): void {
  const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight);
  const w = image.naturalWidth * scale;
  const h = image.naturalHeight * scale;
  ctx.drawImage(image, x + (width - w) / 2, y + (height - h) / 2, w, h);
}

/** The direct PNG subset of Kitty graphics used by Codex, with one placement per image. */
export class KittyGraphicsAddon implements ITerminalAddon {
  constructor(private readonly replaying: () => boolean) {}

  private terminal!: Terminal;
  private listeners: IDisposable[] = [];
  private escaped = false;
  private highSurrogate = '';
  private afterCell = false;
  private upload?: { fields: Fields; data: string; chunks: number };
  private pictures = new Map<string, Picture>();
  private bytes = 0;
  private canvas?: HTMLCanvasElement;

  // xterm 6 ignores APC. Route its body through a private DCS so xterm handles splits,
  // cancellation, and the cursor position at the exact point of the command.
  translate(data: string): string {
    if (!data) return data;
    if (this.highSurrogate) data = this.highSurrogate + data;
    this.highSurrogate = data.endsWith(KITTY_CELL[0]) ? KITTY_CELL[0] : '';
    if (this.highSurrogate) data = data.slice(0, -1);
    if (!data) return data;
    if (this.afterCell && ROW_MARKS.includes(data[0]))
      data = ROW_SELECTORS[ROW_MARKS.indexOf(data[0])] + data.slice(1);
    this.afterCell = data.endsWith(KITTY_CELL);
    if (data.includes(KITTY_CELL)) {
      data = data.replaceAll(KITTY_CELL, PLACEHOLDER);
      for (let row = 0; row < ROW_MARKS.length; row++) {
        data = data.replaceAll(PLACEHOLDER + ROW_MARKS[row], PLACEHOLDER + ROW_SELECTORS[row]);
      }
    }
    if (this.escaped && data.startsWith('_')) data = 'P+z' + data.slice(1);
    this.escaped = data.endsWith('\x1b');
    return data.replaceAll('\x1b_', '\x1bP+z');
  }

  activate(terminal: Terminal): void {
    this.terminal = terminal;
    this.listeners.push(
      terminal.parser.registerDcsHandler({ intermediates: '+', final: 'z' }, (data) => {
        if (!data.startsWith('G')) return false;
        this.command(data.slice(1));
        return true;
      }),
      // tmux records XTVERSION as client_termtype. Codex requires a Kitty-compatible
      // client before sending virtual placements through tmux.
      terminal.parser.registerCsiHandler({ prefix: '>', final: 'q' }, () => {
        if (!this.replaying()) terminal.input('\x1bP>|kitty(Komla)\x1b\\', false);
        return true;
      }),
      terminal.onRender(() => this.draw()),
      // xterm preserves normal scrollback across alternate-screen programs. Each
      // buffer has its own image IDs, but both share the same memory budget.
      terminal.buffer.onBufferChange(() => this.clear('alternate')),
      terminal.parser.registerEscHandler({ final: 'c' }, () => {
        this.clear();
        return false;
      }),
      terminal.parser.registerCsiHandler({ final: 'J' }, (params) => {
        // A tmux repaint can clear the screen between the upload and its placeholders.
        if (params[0] === 2) {
          for (const [id, picture] of this.pictures) {
            if (picture.buffer === terminal.buffer.active.type && picture.placement?.anchor)
              this.remove(id);
          }
        }
        return false;
      })
    );
  }

  reset(): void {
    this.escaped = false;
    this.highSurrogate = '';
    this.afterCell = false;
    this.clear();
  }

  dispose(): void {
    for (const listener of this.listeners) listener.dispose();
    this.reset();
  }

  private key(id: number): string {
    return this.terminal.buffer.active.type + ':' + id;
  }

  private clear(buffer?: IBuffer['type']): void {
    this.upload = undefined;
    for (const [id, picture] of this.pictures) {
      if (!buffer || picture.buffer === buffer) this.remove(id);
    }
    this.canvas?.remove();
    this.canvas = undefined;
  }

  private remove(id: string, keep = false): void {
    const picture = this.pictures.get(id);
    if (!picture) return;
    picture.placement?.anchor?.marker.dispose();
    picture.placement = undefined;
    if (keep) return;
    picture.image.onload = null;
    picture.image.onerror = null;
    picture.image.removeAttribute('src');
    this.bytes -= picture.bytes;
    this.pictures.delete(id);
  }

  private command(body: string): void {
    const separator = body.indexOf(';');
    const header = separator < 0 ? body : body.slice(0, separator);
    const chunk = separator < 0 ? '' : body.slice(separator + 1);
    if (header.length > 256 || chunk.length > 4096 || !/^[A-Za-z0-9+/]*={0,2}$/.test(chunk)) {
      this.upload = undefined;
      return;
    }
    const fields: Fields = Object.fromEntries(header.split(',').map((pair) => pair.split('=')));
    if (fields.a || fields.t || fields.f || fields.i) this.upload = undefined;
    const id = this.key(Number(fields.i));
    if (fields.a === 'd') {
      if (fields.d === 'I' || fields.d === 'i') this.remove(id, fields.d === 'i');
      else if (!fields.d || fields.d === 'A' || fields.d === 'a')
        this.clear(this.terminal.buffer.active.type);
      this.terminal.refresh(0, this.terminal.rows - 1);
      return;
    }
    if (fields.a === 'p') {
      const picture = this.pictures.get(id);
      if (picture) {
        this.remove(id, true);
        picture.placement = this.place(fields);
        this.terminal.refresh(0, this.terminal.rows - 1);
      }
      return;
    }
    this.transmit(fields, chunk);
  }

  private transmit(fields: Fields, chunk: string): void {
    if (!this.upload) {
      const id = Number(fields.i);
      if (
        !['T', 't'].includes(fields.a) ||
        fields.f !== '100' ||
        (fields.t && fields.t !== 'd') ||
        !Number.isSafeInteger(id) ||
        id <= 0
      ) {
        return;
      }
      this.upload = { fields, data: '', chunks: 0 };
    }
    const upload = this.upload;
    // Bound fragment overhead too, even for streams of one-byte chunks.
    upload.chunks++;
    if (
      !chunk ||
      upload.chunks > 4096 ||
      upload.data.length + chunk.length > MAX_PAYLOAD ||
      (fields.m === '1' && chunk.includes('='))
    ) {
      this.upload = undefined;
      return;
    }
    upload.data += chunk;
    if (fields.m === '1') return;
    this.upload = undefined;
    this.store(upload.fields, upload.data);
  }

  private store(fields: Fields, data: string): void {
    const bytes = pngCost(data);
    if (!bytes || bytes > MAX_STORAGE) return;
    const key = this.key(Number(fields.i));
    this.remove(key);
    for (const oldest of this.pictures.keys()) {
      if (this.bytes + bytes <= MAX_STORAGE && this.pictures.size < 64) break;
      this.remove(oldest);
    }
    const image = new Image();
    const placement = fields.a === 'T' ? this.place(fields) : undefined;
    this.pictures.set(key, { buffer: this.terminal.buffer.active.type, image, bytes, placement });
    this.bytes += bytes;
    image.onload = () => this.draw();
    image.onerror = () => {
      this.remove(key);
      this.draw();
    };
    image.src = 'data:image/png;base64,' + data;
  }

  private place(fields: Fields): Placement | undefined {
    const cols = Number(fields.c),
      rows = Number(fields.r);
    if (
      !Number.isInteger(cols) ||
      !Number.isInteger(rows) ||
      cols <= 0 ||
      rows <= 0 ||
      cols > 4096 ||
      rows > 4096
    ) {
      return;
    }
    if (fields.U === '1') return { cols, rows };
    return {
      cols,
      rows,
      anchor: { marker: this.terminal.registerMarker(), x: this.terminal.buffer.active.cursorX },
    };
  }

  private draw(): void {
    const buffer = this.terminal.buffer.active;
    if (
      !this.pictures.size ||
      !Array.from(this.pictures.values()).some(
        (picture) => picture.buffer === buffer.type && picture.placement
      )
    ) {
      this.canvas?.remove();
      this.canvas = undefined;
      return;
    }
    const terminal = this.terminal;
    const screen = terminal.element?.querySelector<HTMLElement>('.xterm-screen');
    if (!screen) return;
    const w = parseFloat(screen.style.width),
      h = parseFloat(screen.style.height);
    if (!(w > 0 && h > 0)) return;
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
      Object.assign(this.canvas.style, {
        position: 'absolute',
        inset: '0',
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        zIndex: '5',
      });
      screen.appendChild(this.canvas);
    }
    const canvas = this.canvas;
    const width = Math.round(w * devicePixelRatio),
      height = Math.round(h * devicePixelRatio);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);
    const cw = width / terminal.cols,
      ch = height / terminal.rows;
    let virtual = false;
    for (const { image, placement, buffer: owner } of this.pictures.values()) {
      if (owner !== buffer.type || !placement || !image.naturalWidth) continue;
      if (!placement.anchor) {
        virtual = true;
        continue;
      }
      const { marker, x } = placement.anchor;
      if (marker.isDisposed) continue;
      drawFitted(
        ctx,
        image,
        x * cw,
        (marker.line - buffer.viewportY) * ch,
        placement.cols * cw,
        placement.rows * ch
      );
    }
    if (!virtual) return;
    this.drawVirtual(ctx, cw, ch);
  }

  private drawVirtual(ctx: CanvasRenderingContext2D, cw: number, ch: number): void {
    const terminal = this.terminal;
    const buffer = terminal.buffer.active;
    // tmux can move or erase individual rows without sending another graphics command.
    for (let y = 0; y < terminal.rows; y++) {
      const line = buffer.getLine(buffer.viewportY + y);
      if (!line?.translateToString(true).includes(PLACEHOLDER)) continue;
      for (let x = 0; x < terminal.cols; x++) {
        const cell = line.getCell(x);
        if (!cell?.isFgRGB() || !cell.getChars().startsWith(PLACEHOLDER)) continue;
        const id = cell.getFgColor();
        const picture = this.pictures.get(this.key(id));
        const placement = picture?.placement;
        if (!picture?.image.naturalWidth || !placement || placement.anchor) continue;
        const mark = cell.getChars().slice(2);
        // Only the first cell identifies the source row. After an erase,
        // unmarked cells cannot start a second copy of the image.
        const row = mark.length === 1 ? ROW_SELECTORS.indexOf(mark) : -1;
        if (row < 0 || row >= placement.rows) continue;
        const count = placeholderWidth(line, x, id, placement.cols);
        const top = Math.round(y * ch),
          bottom = Math.round((y + 1) * ch);
        const image = picture.image;
        ctx.save();
        ctx.beginPath();
        ctx.rect(x * cw, top, count * cw, bottom - top);
        ctx.clip();
        drawFitted(ctx, image, x * cw, (y - row) * ch, placement.cols * cw, placement.rows * ch);
        ctx.restore();
        x += count - 1;
      }
    }
  }
}
