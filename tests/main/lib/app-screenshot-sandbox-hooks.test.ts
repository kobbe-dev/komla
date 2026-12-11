import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { restoreHookFiles, snapshotHookFiles } from '../../../e2e/app-screenshot/sandbox-hooks';

const realHook = (cli: string) =>
  JSON.stringify({
    model: 'opus',
    hooks: {
      Stop: [
        {
          hooks: [
            { type: 'command', command: `"${cli}" notify --event Stop # komla-notification-hook` },
          ],
        },
      ],
    },
  });

let home: string;
let claudeSettings: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-hooks-'));
  claudeSettings = path.join(home, '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(claudeSettings), { recursive: true });
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

describe('restoreHookFiles', () => {
  it("puts back the real Komla hook a run's hook replaced in place", () => {
    const sandbox = '/tmp/komla-app-screenshot-8UBQAq';
    const before = realHook('/home/me/.komla/bin/komla');
    fs.writeFileSync(claudeSettings, before);
    const snapshot = snapshotHookFiles(home);

    fs.writeFileSync(claudeSettings, realHook(`${sandbox}/bin/komla`));

    expect(restoreHookFiles(snapshot, sandbox)).toEqual([claudeSettings]);
    expect(fs.readFileSync(claudeSettings, 'utf8')).toBe(before);
  });

  it('knows a Windows sandbox by the forward slashes its hooks use', () => {
    const sandbox = 'C:\\Users\\me\\AppData\\Local\\Temp\\komla-app-screenshot-ab12cd';
    const before = realHook('C:/Users/me/.komla/bin/komla.exe');
    fs.writeFileSync(claudeSettings, before);
    const snapshot = snapshotHookFiles(home);

    fs.writeFileSync(
      claudeSettings,
      realHook('C:/Users/me/AppData/Local/Temp/komla-app-screenshot-ab12cd/bin/komla.exe')
    );

    expect(restoreHookFiles(snapshot, sandbox)).toEqual([claudeSettings]);
    expect(fs.readFileSync(claudeSettings, 'utf8')).toBe(before);
  });

  it('removes a hook file the run created', () => {
    const sandbox = '/tmp/komla-app-screenshot-8UBQAq';
    const snapshot = snapshotHookFiles(home);
    const codexHooks = path.join(home, '.codex', 'hooks.json');
    fs.mkdirSync(path.dirname(codexHooks), { recursive: true });
    fs.writeFileSync(codexHooks, realHook(`${sandbox}/bin/komla`));

    expect(restoreHookFiles(snapshot, sandbox)).toEqual([codexHooks]);
    expect(fs.existsSync(codexHooks)).toBe(false);
  });

  it("leaves a file the run's hooks didn't reach, even one that changed", () => {
    fs.writeFileSync(claudeSettings, realHook('/home/me/.komla/bin/komla'));
    const snapshot = snapshotHookFiles(home);
    const changed = realHook('/opt/komla/bin/komla');
    fs.writeFileSync(claudeSettings, changed);

    expect(restoreHookFiles(snapshot, '/tmp/komla-app-screenshot-8UBQAq')).toEqual([]);
    expect(fs.readFileSync(claudeSettings, 'utf8')).toBe(changed);
  });
});
