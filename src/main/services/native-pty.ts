import { StringDecoder } from 'node:string_decoder';

import type { IPty } from 'node-pty';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';

export interface NativePtyLaunch {
  hostId: string;
  background?: boolean;
  prepare?(): Promise<void>;
  action?: 'start' | 'reconnect' | 'replace';
  open(
    size: { cols: number; rows: number },
    signal: AbortSignal
  ): Promise<ChildProcessWithoutNullStreams>;
}

const SNAPSHOT = 17;
const OUTPUT = 18;
const SIZE = 19;
const EXIT = 20;
const RESYNC = 21;
const MAX_FRAME = 8 * 1024 * 1024;
const MAX_WRITE = 65535;
const MAX_QUEUE = 1024 * 1024;

function dimensions(cols: number, rows: number): Buffer {
  const size = Buffer.alloc(4);
  size.writeUInt16BE(Math.max(2, Math.min(cols, 400)));
  size.writeUInt16BE(Math.max(2, Math.min(rows, 200)), 2);
  return size;
}

function request(kind: number, body: Buffer): Buffer {
  const frame = Buffer.allocUnsafe(5 + body.length);
  frame.writeUInt32BE(1 + body.length);
  frame[4] = kind;
  body.copy(frame, 5);
  return frame;
}

/** One SSH attachment. Only the session manager may stop the remote process.
 * A new attachment always starts with a snapshot and never retries a write. */
export class NativePty implements IPty {
  readonly process = 'ssh';
  handleFlowControl = false;
  private readonly startedAt = performance.now();
  private readonly controller = new AbortController();
  private child?: ChildProcessWithoutNullStreams;
  private paused = false;
  private passive: boolean;
  private ended = false;
  private decoder = new StringDecoder('utf8');
  private sequence?: bigint;
  private resizeTimer?: ReturnType<typeof setTimeout>;
  private pendingSize?: Buffer;
  private readonly header = Buffer.alloc(4);
  private body?: Buffer;
  private offset = 0;
  private dataListener?: (data: string) => void;
  private exitListener?: (exit: { exitCode: number }) => void;

  constructor(
    private readonly launch: NativePtyLaunch,
    public cols: number,
    public rows: number,
    private readonly reportAttach?: (elapsedMs: number, snapshotBytes: number | null) => void
  ) {
    this.passive = launch.background === true;
    // Match node-pty's asynchronous events even when installation fails immediately.
    queueMicrotask(() => void this.connect());
  }

  get pid(): number {
    return this.child?.pid ?? 0;
  }

  onData: IPty['onData'] = (listener) => {
    this.dataListener = listener;
    return {
      dispose: () => {
        this.dataListener = undefined;
      },
    };
  };
  onExit: IPty['onExit'] = (listener) => {
    this.exitListener = listener;
    return {
      dispose: () => {
        this.exitListener = undefined;
      },
    };
  };

  private async connect(): Promise<void> {
    if (this.ended) return;
    try {
      const child = await this.launch.open(this, this.controller.signal);
      child.on('error', () => this.finish(1));
      child.stdin.on('error', () => this.finish(1));
      child.stdout.on('error', () => this.finish(1));
      child.stderr.on('error', () => this.finish(1));
      child.stderr.resume();
      if (this.ended) {
        child.kill();
        return;
      }
      this.child = child;
      if (this.paused) child.stdout.pause();
      child.stdout.on('data', (chunk: Buffer) => this.receive(chunk));
      child.once('close', () => this.finish(1));
    } catch {
      // SSH errors can contain the complete launch command, including the prompt.
      this.finish(1);
    }
  }

  private finish(exitCode: number): void {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.resizeTimer);
    this.controller.abort();
    this.child?.kill();
    if (this.sequence === undefined && exitCode !== 0) {
      this.reportAttach?.(Math.round(performance.now() - this.startedAt), null);
      this.dataListener?.(
        '\r\n[komla] Could not attach to the native SSH terminal. Check the connection and companion installation.\r\n'
      );
    }
    this.exitListener?.({ exitCode });
  }

  // Decode complete frames directly out of the SSH read. Only a split
  // frame (typically a snapshot) needs a separate allocation and copy.
  private receive(chunk: Buffer): void {
    while (chunk.length && !this.ended) {
      const target = this.body ?? this.header;
      const n = chunk.copy(target, this.offset);
      this.offset += n;
      chunk = chunk.subarray(n);
      if (this.offset !== target.length) continue;
      this.offset = 0;
      if (!this.body) {
        const length = this.header.readUInt32BE();
        if (length < 9 || length > MAX_FRAME) return this.finish(1);
        if (chunk.length >= length) {
          this.event(chunk.subarray(0, length));
          chunk = chunk.subarray(length);
        } else {
          this.body = Buffer.allocUnsafe(length);
        }
      } else {
        this.body = undefined;
        this.event(target);
      }
    }
  }

  private event(frame: Buffer): void {
    const kind = frame[0];
    const seq = frame.readBigUInt64BE(1);
    const payload = frame.subarray(9);
    if (this.sequence === undefined) {
      if (kind !== SNAPSHOT || payload.length < 4) return this.finish(1);
      this.reportAttach?.(Math.round(performance.now() - this.startedAt), payload.length - 4);
      this.sequence = seq;
      const wanted = dimensions(this.cols, this.rows);
      if (!payload.subarray(0, 4).equals(wanted)) {
        this.resize(this.cols, this.rows);
        if (this.ended) return;
      }
      this.dataListener?.(
        `\x1b]7337;host=ssh:${this.launch.hostId}\x07\x1b]7337;remote-ready\x07\x1bc${this.decoder.write(payload.subarray(4))}`
      );
      return;
    }
    if (kind === RESYNC) {
      // The owner skipped output while our pipe was blocked. Cancel any
      // unfinished escape and discard incomplete UTF-8 before the new screen.
      if (seq <= this.sequence || payload.length < 4) return this.finish(1);
      this.sequence = seq;
      this.decoder = new StringDecoder('utf8');
      this.dataListener?.(`\x18\x1bc${this.decoder.write(payload.subarray(4))}`);
      return;
    }
    if (seq !== this.sequence + BigInt(1)) return this.finish(1);
    this.sequence = seq;
    if (kind === EXIT && payload.length === 4) return this.finish(payload.readInt32BE());
    // Another viewer owns this size. Keep our own dimensions for our next input.
    if (kind === SIZE && payload.length === 4) return;
    if (kind !== OUTPUT) return this.finish(1);
    const text = this.decoder.write(payload);
    if (text) this.dataListener?.(text);
  }

  private send(frame: Buffer): void {
    const pipe = this.child?.stdin;
    if (!pipe || this.ended || pipe.destroyed || this.sequence === undefined)
      throw new Error('SSH terminal is not attached');
    pipe.write(frame);
  }

  write(data: string | Buffer): void {
    if (this.passive) {
      // The owner answers DECRQM until our first input. A mounted xterm can
      // answer too, which would otherwise steal focus from another desktop.
      // oxlint-disable-next-line no-control-regex -- matches the ESC in a mode reply
      if (/^(?:\x1b\[\?\d+;[0-4]\$y)+$/.test(data.toString())) return;
      if (data.length) this.passive = false;
    }
    this.flushResize();
    const bytes = Buffer.from(data);
    if ((this.child?.stdin.writableLength ?? 0) + bytes.length > MAX_QUEUE)
      throw new Error('SSH terminal input queue full');
    for (let i = 0; i < bytes.length; i += MAX_WRITE)
      this.send(request(3, bytes.subarray(i, i + MAX_WRITE)));
  }

  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    if (this.ended || this.sequence === undefined) return;
    if (!this.child?.stdin.writable) return this.finish(1);
    this.pendingSize = dimensions(cols, rows);
    if (this.resizeTimer) return;
    // Send the first size immediately, then at most once per display frame.
    this.flushResize();
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = undefined;
      if (this.pendingSize) this.resize(this.cols, this.rows);
    }, 16);
  }

  private flushResize(): void {
    if (!this.pendingSize) return;
    const size = this.pendingSize;
    this.pendingSize = undefined;
    this.send(request(4, size));
  }
  clear(): void {}
  pause(): void {
    this.paused = true;
    this.child?.stdout.pause();
  }
  resume(): void {
    this.paused = false;
    this.child?.stdout.resume();
  }
  kill(signal?: string): void {
    if (signal === 'SIGSTOP' || signal === 'SIGCONT') return;
    this.finish(0);
  }
}
