import { stat } from 'fs';

/**
 * Node runs file operations and hostname lookups on a small pool of worker threads, 4 by default,
 * and node-pty writes every keystroke to a terminal with an fs.write on that pool. When 4 slow
 * operations hold it, such as lookups of a host while the network is down, no terminal takes
 * input, though their output, read another way, still shows. A bigger pool keeps a few stuck
 * operations from freezing typing.
 *
 * libuv reads UV_THREADPOOL_SIZE once, as the pool takes its first task, so bootstrap.ts, the
 * main process's entry, imports this module first, and it starts the pool at once and takes the
 * variable out again, so programs run in terminals don't inherit it. A size the user set is kept.
 */
export const WORKER_POOL_SIZE = Number(process.env.UV_THREADPOOL_SIZE) || 16;

if (!process.env.UV_THREADPOOL_SIZE) {
  process.env.UV_THREADPOOL_SIZE = String(WORKER_POOL_SIZE);
  stat(process.execPath, () => undefined);
  delete process.env.UV_THREADPOOL_SIZE;
}
