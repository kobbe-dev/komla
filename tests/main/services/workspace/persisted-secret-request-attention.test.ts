import { describe, expect, it } from 'vitest';

import { normalizePersistedSshTerminals } from '../../../../src/main/services/workspace/persisted-workspace';
import { SECRET_REQUEST_ATTENTION_SOURCE } from '../../../../src/shared/types';

import type { PersistedWorkspace } from '../../../../src/main/services/workspace/persisted-workspace';

// A Secret request ends with the Komla that showed it, so the prompt it put on a tab isn't restored.
describe('a Secret request’s prompt', () => {
  it('is not read back after a restart, unlike an agent’s own prompt', () => {
    const terminal = (id: string, source: string) => ({
      id,
      name: 'Claude',
      createdAt: 1,
      attention: { kind: 'input-required', source, updatedAt: 1, terminalId: id },
    });
    const [secret, permission] = normalizePersistedSshTerminals([
      terminal('t1', SECRET_REQUEST_ATTENTION_SOURCE),
      terminal('t2', 'claude-code'),
    ] as unknown as PersistedWorkspace['terminals']);

    expect(secret.attention).toBeUndefined();
    expect(permission.attention).toMatchObject({ source: 'claude-code' });
  });
});
