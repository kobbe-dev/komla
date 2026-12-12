import type { Logger } from './logger';
import type { terminalInputReportSchema } from '../../shared/ipc/schemas/terminal-ipc.schemas';
import type { Input } from 'electron';
import type { z } from 'zod';

type Report = z.infer<typeof terminalInputReportSchema>;
type Snapshot = { seq: number; queue: 'pending' | 'empty' | 'unknown'; paused: boolean };

// IPty.write returns before the OS write finishes. Inspect only queue occupancy, never buffers.
// These are private node-pty fields. A version without them still gets the other diagnostics.
export function writeQueue(pty: object): Snapshot['queue'] {
  const { _writeStream, _agent } = pty as {
    _writeStream?: { _writeQueue?: unknown[] };
    _agent?: { inSocket?: { writableLength?: number } };
  };
  const length = _writeStream?._writeQueue?.length ?? _agent?.inSocket?.writableLength;
  return typeof length === 'number' ? (length ? 'pending' : 'empty') : 'unknown';
}

interface Sample {
  started: number;
  terminalId?: string;
  keys: number;
  writeAccepted?: boolean;
  seq?: number;
  timer: ReturnType<typeof setTimeout>;
  waiting?: boolean;
  report?: Report;
}

/** One short observation per window. No key values, input sizes or output are retained. */
export class TerminalInputWatch {
  private sample?: Sample;
  private nextReport = 0;

  constructor(
    private readonly snapshot: (id: string) => Snapshot | undefined,
    private readonly probe: (started: number, id?: string) => void,
    private readonly logger: Pick<Logger, 'warn' | 'info'>
  ) {}

  key(
    id: string | undefined,
    event: Pick<Input, 'type' | 'key' | 'control' | 'meta' | 'alt' | 'isComposing'>
  ): void {
    if (
      event.type !== 'keyDown' ||
      event.control ||
      event.meta ||
      event.alt ||
      event.isComposing ||
      (event.key.length !== 1 && event.key !== 'Enter' && event.key !== 'Backspace')
    )
      return;
    if (Date.now() < this.nextReport) return;
    if (this.sample && this.sample.terminalId !== id) this.reset();
    this.sample ??= {
      started: Date.now(),
      terminalId: id,
      keys: 0,
      timer: setTimeout(() => this.check(), 5000),
    };
    this.sample.keys++;
  }

  // A successful return means node-pty accepted the write. It can still be queued.
  input(id: string, accepted: boolean): void {
    const s = this.sample;
    if (!s || s.terminalId !== id) return;
    if (s.writeAccepted === undefined) s.seq = this.snapshot(id)?.seq;
    s.writeAccepted = accepted;
  }

  reset(): void {
    clearTimeout(this.sample?.timer);
    this.sample = undefined;
  }

  private check(): void {
    const s = this.sample!;
    if (s.keys < 3) return this.reset();
    const current = s.terminalId ? this.snapshot(s.terminalId) : undefined;
    if (
      s.writeAccepted &&
      current &&
      s.seq !== undefined &&
      current.seq !== s.seq &&
      current.queue !== 'pending'
    )
      return this.reset();
    s.waiting = true;
    // A key may just have been written. Allow the queue time to drain and output to arrive.
    s.timer = setTimeout(() => this.finish(s.report), 2000);
    this.probe(s.started, s.terminalId);
  }

  report(started: number, report: Report): void {
    if (this.sample?.waiting && this.sample.started === started) this.sample.report = report;
  }

  private finish(report?: Report): void {
    const s = this.sample!;
    this.reset();
    // No focus report can itself be the problem. Ignore typing elsewhere in the app.
    if (!s.terminalId && !report?.terminalTarget) return;
    const current = s.terminalId ? this.snapshot(s.terminalId) : undefined;
    const output = current && s.seq !== undefined ? current.seq !== s.seq : undefined;
    if (s.writeAccepted && output && current?.queue !== 'pending') return;
    this.nextReport = Date.now() + 60000;
    const details = {
      terminalFocused: !!s.terminalId,
      rendererReplied: !!report,
      ...report,
      inputReceived: s.writeAccepted !== undefined,
      writeAccepted: s.writeAccepted,
      ptyPresent: !!current,
      writeQueue: current?.queue,
      outputAdvanced: output,
      outputPaused: current?.paused,
    };
    // Password prompts and other programs can legitimately produce no echo.
    if (s.writeAccepted && current && current.queue !== 'pending') {
      this.logger.info('Terminal input received without observed output', details);
    } else {
      this.logger.warn('Possible terminal input stall', details);
    }
  }
}
