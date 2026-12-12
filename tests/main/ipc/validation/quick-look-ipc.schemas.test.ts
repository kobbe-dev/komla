import { describe, expect, it } from 'vitest';

import { quickLookPopOutArgsSchema } from '../../../../src/shared/ipc/schemas/quick-look-ipc.schemas';

describe('Quick Look pop-out', () => {
  it('only accepts a null terminal ID for workspace files', () => {
    const payload = {
      workspaceId: 'ws-1',
      onSshHost: false,
      viewMode: 'preview',
      theme: { className: 'dark', style: '' },
    };
    const workspace = {
      path: 'index.html',
      source: { kind: 'workspace', filePath: 'index.html' },
      terminalId: null,
    };
    const terminal = {
      path: '/tmp/index.html',
      source: { kind: 'terminal', fullPath: '/tmp/index.html' },
      terminalId: 'term-1',
    };
    const accepts = (item: unknown) =>
      quickLookPopOutArgsSchema.safeParse([{ ...payload, item }]).success;
    expect(accepts(workspace)).toBe(true);
    expect(accepts(terminal)).toBe(true);
    expect(accepts({ ...terminal, terminalId: null })).toBe(false);
  });
});
