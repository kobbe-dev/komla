import type { Logger } from './logger';
import type { IPty } from 'node-pty';

interface ErrorEmittingSocket {
  on(event: 'error', listener: (error: NodeJS.ErrnoException) => void): unknown;
}

interface WindowsPtyInternals {
  _agent?: {
    inSocket?: ErrorEmittingSocket;
  };
}

const TRANSIENT_WRITE_CODES = new Set(['EAGAIN', 'EPIPE', 'EOF', 'EBADF']);
const GUARDED_SOCKETS = new WeakSet<object>();

/**
 * node-pty's WindowsPtyAgent opens a libuv pipe socket (`_agent.inSocket`) for ConPTY
 * stdin without attaching an `error` listener. When an async write fails (e.g. `EAGAIN`
 * under pipe backpressure or `EPIPE`/`EOF` as the shell exits), Node turns the unhandled
 * `error` event into an uncaughtException and crashes the app.
 */
export function guardPtyInputSocket(
  ptyProcess: IPty,
  logger: Pick<Logger, 'warn' | 'error'>,
  context: Record<string, unknown>
): void {
  const inSocket = (ptyProcess as unknown as WindowsPtyInternals)._agent?.inSocket;
  if (!inSocket || typeof inSocket.on !== 'function' || GUARDED_SOCKETS.has(inSocket)) {
    return;
  }
  GUARDED_SOCKETS.add(inSocket);
  inSocket.on('error', (error: NodeJS.ErrnoException) => {
    const code = error?.code;
    const details = { ...context, code, message: error?.message ?? String(error) };
    if (code && TRANSIENT_WRITE_CODES.has(code)) {
      logger.warn('PTY input socket write error', details);
    } else {
      logger.error('PTY input socket error', details);
    }
  });
}
