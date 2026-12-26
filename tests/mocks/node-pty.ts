/**
 * Node-pty mocks for testing terminal/PTY-related services.
 *
 * Usage:
 * ```ts
 * import { mockNodePty } from '../../mocks/node-pty'
 *
 * vi.mock('node-pty', () => mockNodePty())
 * ```
 */

import { EventEmitter } from 'events';

import { vi } from 'vitest';

/**
 * Mock IPty instance that simulates a pseudo-terminal.
 */
interface MockIPty extends EventEmitter {
  pid: number;
  cols: number;
  rows: number;
  process: string;
  handleFlowControl: boolean;

  write: ReturnType<typeof vi.fn>;
  resize: ReturnType<typeof vi.fn>;
  clear: ReturnType<typeof vi.fn>;
  kill: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
  resume: ReturnType<typeof vi.fn>;

  // Test utilities
  _id: string;
  _cwd: string;
  _command: string | null;
  _killed: boolean;
}

/**
 * Create a mock IPty instance.
 */
function createMockIPty(
  id: string,
  shell: string,
  _args: string[],
  options: { cwd?: string; cols?: number; rows?: number } = {}
): MockIPty {
  const pty = new EventEmitter() as MockIPty;

  pty.pid = Math.floor(Math.random() * 100000);
  pty.cols = options.cols || 80;
  pty.rows = options.rows || 24;
  pty.process = shell;
  pty.handleFlowControl = false;

  pty._id = id;
  pty._cwd = options.cwd || process.cwd();
  pty._command = null;
  pty._killed = false;
  (pty as unknown as { ptsName: string }).ptsName = `/dev/ttys${String(pty.pid).padStart(3, '0')}`;

  pty.write = vi.fn((data: string) => {
    // Simulate echo if not killed
    if (!pty._killed) {
      pty.emit('data', data);
    }
  });

  pty.resize = vi.fn((cols: number, rows: number) => {
    pty.cols = cols;
    pty.rows = rows;
  });

  pty.clear = vi.fn();
  pty.pause = vi.fn();
  pty.resume = vi.fn();

  pty.kill = vi.fn((signal?: string) => {
    pty._killed = true;
    pty.emit('exit', signal === 'SIGKILL' ? 137 : 0, signal || 'SIGTERM');
  });

  return pty;
}

interface PtyController {
  mock: MockNodePtyModule;
  spawn: ReturnType<typeof vi.fn>;
}

/**
 * Create a PTY controller for managing mock terminals.
 */
function createPtyController(): PtyController {
  let idCounter = 0;

  const spawn = vi.fn((shell: string, args: string[] = [], options: SpawnOptions = {}) => {
    const id = `pty-${idCounter++}`;
    return createMockIPty(id, shell, args, options);
  });

  return {
    mock: {
      spawn,
      // node-pty also exports these but they're rarely used in tests
      native: undefined,
      ITerminal: undefined,
    },
    spawn,
  };
}

interface SpawnOptions {
  name?: string;
  cols?: number;
  rows?: number;
  cwd?: string;
  env?: Record<string, string | undefined>;
  encoding?: string;
  handleFlowControl?: boolean;
  conptyInheritCursor?: boolean;
}

interface MockNodePtyModule {
  spawn: ReturnType<typeof vi.fn>;
  native: unknown;
  ITerminal: unknown;
}

/**
 * Create basic node-pty mock module.
 */
export function mockNodePty(): MockNodePtyModule {
  return createPtyController().mock;
}
