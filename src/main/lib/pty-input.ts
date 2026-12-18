import { writeSync } from 'fs';

import type { IPty } from 'node-pty';

/** What a terminal's input queue holds; `oldestMs` is how long its oldest write has waited. */
export interface PtyInputState {
  queue: 'pending' | 'empty' | 'unknown';
  oldestMs?: number;
  /** Writes the program wasn't reading for (EAGAIN) since its input last drained. */
  retries?: number;
}

export interface PtyInput {
  /** Throws, like node-pty, when the input can't take it. */
  write(data: string | Buffer): void;
  state(): PtyInputState;
  dispose(): void;
}

/** The private fields of node-pty's UnixTerminal this needs; absent elsewhere (Windows, SSH). */
interface UnixTerminalInternals {
  _fd?: unknown;
  _writable?: boolean;
  _socket?: { destroyed?: boolean };
  _writeStream?: { _writeQueue?: unknown[] };
  _agent?: { inSocket?: { writableLength?: number } };
}

// Bytes written in one event-loop turn before yielding, so a large paste can't hold the main
// thread. A PTY takes about 1 KB to 64 KB per write, so this is a few writes.
const MAX_BYTES_PER_TURN = 256 * 1024;
// More than this waiting means the program stopped reading; refuse more rather than grow.
const MAX_QUEUED_BYTES = 16 * 1024 * 1024;
// A program not reading its input is retried at once, then less often, up to this.
const MAX_RETRY_DELAY_MS = 16;

/**
 * Sends a terminal's input to its program.
 *
 * node-pty writes each keystroke with an fs.write on Node's worker pool, so while slow file
 * operations or native modules hold every worker, no local terminal takes input, though output,
 * read another way, still shows. Its master descriptor is non-blocking, so on macOS and Linux this
 * writes to it directly from the main thread instead, retrying when the program isn't reading.
 * Windows' ConPTY and SSH terminals write through pipes and keep their own write.
 */
export function createPtyInput(
  pty: IPty,
  onError: (error: NodeJS.ErrnoException) => void
): PtyInput {
  const internals = pty as unknown as UnixTerminalInternals;
  if (process.platform === 'win32' || typeof internals._fd !== 'number' || !internals._socket) {
    return {
      write: (data) => pty.write(data as string),
      state: () => ({ queue: nodePtyQueue(internals) }),
      dispose: () => undefined,
    };
  }
  return new DirectPtyInput(
    internals._fd,
    // node-pty closes the descriptor by destroying its socket, and stops writing once closed.
    // Checking both before each write keeps a reused descriptor number from getting input.
    () => internals._writable === false || internals._socket?.destroyed === true,
    onError
  );
}

function nodePtyQueue(internals: UnixTerminalInternals): PtyInputState['queue'] {
  const length =
    internals._writeStream?._writeQueue?.length ?? internals._agent?.inSocket?.writableLength;
  return typeof length === 'number' ? (length ? 'pending' : 'empty') : 'unknown';
}

interface Chunk {
  buffer: Buffer;
  offset: number;
  queuedAt: number;
}

export class DirectPtyInput implements PtyInput {
  private readonly queue: Chunk[] = [];
  private queuedBytes = 0;
  private retries = 0;
  private timer:
    | { kind: 'timeout'; handle: NodeJS.Timeout }
    | { kind: 'immediate'; handle: NodeJS.Immediate }
    | null = null;
  private disposed = false;

  constructor(
    private readonly fd: number,
    private readonly closed: () => boolean,
    private readonly onError: (error: NodeJS.ErrnoException) => void,
    private readonly write_: typeof writeSync = writeSync,
    private readonly now: () => number = Date.now
  ) {}

  write(data: string | Buffer): void {
    if (this.disposed || this.closed()) throw errno('EPIPE', 'PTY input is closed');
    const buffer = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data);
    if (buffer.byteLength === 0) return;
    if (this.queuedBytes + buffer.byteLength > MAX_QUEUED_BYTES) {
      throw errno('ENOBUFS', 'PTY input queue full: its program is not reading');
    }
    this.queue.push({ buffer, offset: 0, queuedAt: this.now() });
    this.queuedBytes += buffer.byteLength;
    // Earlier input still waits for its program; keep the order.
    if (this.queue.length === 1 && !this.timer) this.flush();
  }

  state(): PtyInputState {
    const oldest = this.queue[0];
    if (!oldest) return { queue: 'empty' };
    return { queue: 'pending', oldestMs: this.now() - oldest.queuedAt, retries: this.retries };
  }

  dispose(): void {
    this.disposed = true;
    this.cancelTimer();
    this.queue.length = 0;
    this.queuedBytes = 0;
  }

  private flush(): void {
    this.timer = null;
    let budget = MAX_BYTES_PER_TURN;
    while (this.queue.length) {
      if (this.disposed || this.closed()) return this.dispose();
      if (budget <= 0) {
        this.timer = { kind: 'immediate', handle: setImmediate(() => this.flush()) };
        return;
      }
      const chunk = this.queue[0];
      const length = Math.min(chunk.buffer.byteLength - chunk.offset, budget);
      let written: number;
      try {
        written = this.write_(this.fd, chunk.buffer, chunk.offset, length);
      } catch (error) {
        const err = error as NodeJS.ErrnoException;
        if (err.code === 'EAGAIN' || err.code === 'EWOULDBLOCK' || err.code === 'EINTR') {
          this.retryLater();
          return;
        }
        // The program's side is gone (EIO) or the descriptor is: nothing queued can arrive.
        this.dispose();
        this.onError(err);
        return;
      }
      this.retries = 0;
      budget -= written;
      chunk.offset += written;
      this.queuedBytes -= written;
      if (chunk.offset >= chunk.buffer.byteLength) this.queue.shift();
    }
  }

  private retryLater(): void {
    const delay = this.retries === 0 ? 0 : Math.min(2 ** (this.retries - 1), MAX_RETRY_DELAY_MS);
    this.retries++;
    this.timer =
      delay === 0
        ? { kind: 'immediate', handle: setImmediate(() => this.flush()) }
        : { kind: 'timeout', handle: setTimeout(() => this.flush(), delay) };
  }

  private cancelTimer(): void {
    if (this.timer?.kind === 'timeout') clearTimeout(this.timer.handle);
    else if (this.timer?.kind === 'immediate') clearImmediate(this.timer.handle);
    this.timer = null;
  }
}

function errno(code: string, message: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(message);
  error.code = code;
  return error;
}
