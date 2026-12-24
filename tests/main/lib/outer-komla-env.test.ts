import { describe, expect, it } from 'vitest';

import { outerKomlaVars } from '../../../scripts/outer-komla-env.mjs';

describe('outerKomlaVars', () => {
  it("names the running app's variables and the session around it", () => {
    const names = [
      'KOMLA_API_URL',
      'KOMLA_CLI',
      'KOMLA_TERMINAL_ID',
      'KOMLA_SOMETHING_NEW',
      'TMUX',
      'TMUX_PANE',
      'CLAUDE_CODE_ENTRYPOINT',
    ];
    expect(outerKomlaVars(Object.fromEntries(names.map((name) => [name, 'x'])))).toEqual(names);
  });

  it('keeps the switches a developer passes, and everything else', () => {
    expect(
      outerKomlaVars({
        KOMLA_FORCE_NATIVE_TESTS: '1',
        KOMLA_E2E_HIDE_WINDOWS: '1',
        KOMLA_DEV_DRY_RUN: '1',
        KOMLA_DIAGNOSTICS: '0',
        KOMLA_ENV: 'production',
        KOMLA_DIAGNOSTICS_INTERVAL_MS: '5',
        KOMLA_PERF_WORKSPACES: '20',
        CLAUDE_CONFIG_DIR: '/x',
        PATH: '/bin',
      })
    ).toEqual([]);
  });
});
