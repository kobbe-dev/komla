import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mockElectron } from '../../../mocks/electron';

vi.mock('electron', () => mockElectron());

const wsl = vi.hoisted(() => ({ mode: false }));
vi.mock('../../../../src/main/lib/wsl', () => ({ isWslMode: () => wsl.mode }));

const { claudeProjectKey, trustScratchFolder } =
  await import('../../../../src/main/services/workspace/scratch-trust');

let home: string;
let root: string;

function claudeJson(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(home, '.claude.json'), 'utf-8'));
}

function scratchFolder(name: string): string {
  const folder = join(root, name);
  mkdirSync(folder, { recursive: true });
  return folder;
}

beforeEach(() => {
  wsl.mode = false;
  home = mkdtempSync(join(tmpdir(), 'komla-trust-home-'));
  root = join(realpathSync(mkdtempSync(join(tmpdir(), 'komla-trust-base-'))), 'scratch');
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(join(root, '..'), { recursive: true, force: true });
});

describe('trustScratchFolder for Claude Code', () => {
  it('trusts the scratch root once, keeping the rest of ~/.claude.json', () => {
    writeFileSync(
      join(home, '.claude.json'),
      JSON.stringify({
        theme: 'dark',
        projects: { '/code/app': { allowedTools: ['Bash'] } },
      })
    );

    trustScratchFolder(scratchFolder('swift-fox'), { home, env: {} });
    const afterFirst = readFileSync(join(home, '.claude.json'), 'utf-8');
    trustScratchFolder(scratchFolder('calm-owl'), { home, env: {} });

    expect(claudeJson()).toEqual({
      theme: 'dark',
      projects: {
        '/code/app': { allowedTools: ['Bash'] },
        [claudeProjectKey(root, process.platform)]: {
          hasTrustDialogAccepted: true,
        },
      },
    });
    expect(readFileSync(join(home, '.claude.json'), 'utf-8')).toBe(afterFirst);
  });

  it('leaves Claude Code alone when it has no ~/.claude.json', () => {
    trustScratchFolder(scratchFolder('swift-fox'), { home, env: {} });

    expect(existsSync(join(home, '.claude.json'))).toBe(false);
  });

  it('leaves a ~/.claude.json it cannot read as it is', () => {
    writeFileSync(join(home, '.claude.json'), '{ not json');

    trustScratchFolder(scratchFolder('swift-fox'), { home, env: {} });

    expect(readFileSync(join(home, '.claude.json'), 'utf-8')).toBe('{ not json');
  });

  it('reads ~/.claude.json again only once it has changed', () => {
    const path = join(home, '.claude.json');
    writeFileSync(path, '{}');
    trustScratchFolder(scratchFolder('swift-fox'), { home, env: {} });
    const trusted = readFileSync(path, 'utf-8');
    const readSpy = vi.spyOn(JSON, 'parse');
    trustScratchFolder(scratchFolder('calm-owl'), { home, env: {} });
    expect(readSpy).not.toHaveBeenCalled();
    readSpy.mockRestore();

    // Claude Code starting over with a new file takes the trust with it.
    writeFileSync(path, '{"theme":"dark"}');
    trustScratchFolder(scratchFolder('bold-elk'), { home, env: {} });

    expect(JSON.parse(readFileSync(path, 'utf-8'))).toEqual({
      ...JSON.parse(trusted),
      theme: 'dark',
    });
  });

  it('leaves a project entry for the root that is not an object as it is', () => {
    const content = JSON.stringify({
      projects: { [claudeProjectKey(root, process.platform)]: 'foo' },
    });
    writeFileSync(join(home, '.claude.json'), content);

    trustScratchFolder(scratchFolder('swift-fox'), { home, env: {} });

    expect(readFileSync(join(home, '.claude.json'), 'utf-8')).toBe(content);
  });

  it("trusts in CLAUDE_CONFIG_DIR's .claude.json when that is set", () => {
    const configDir = join(home, 'claude-config');
    mkdirSync(configDir);
    writeFileSync(join(configDir, '.claude.json'), '{}');
    writeFileSync(join(home, '.claude.json'), '{}');

    trustScratchFolder(scratchFolder('swift-fox'), { home, env: { CLAUDE_CONFIG_DIR: configDir } });

    expect(JSON.parse(readFileSync(join(configDir, '.claude.json'), 'utf-8'))).toEqual({
      projects: { [claudeProjectKey(root, process.platform)]: { hasTrustDialogAccepted: true } },
    });
    expect(readFileSync(join(home, '.claude.json'), 'utf-8')).toBe('{}');
  });

  it('keys a Windows folder with forward slashes, as Claude Code does', () => {
    expect(claudeProjectKey('C:\\Users\\me\\.komla\\scratch', 'win32')).toBe(
      'C:/Users/me/.komla/scratch'
    );
    expect(claudeProjectKey('/home/me/.komla/scratch', 'linux')).toBe('/home/me/.komla/scratch');
  });
});

describe('trustScratchFolder for Copilot', () => {
  const header =
    '// User settings belong in settings.json.\n// This file is managed automatically.\n';

  function copilotConfig(): string {
    return readFileSync(join(home, '.copilot', 'config.json'), 'utf-8');
  }

  it('trusts the scratch root once, keeping the rest of its config.json and its header', () => {
    mkdirSync(join(home, '.copilot'));
    writeFileSync(
      join(home, '.copilot', 'config.json'),
      `${header}${JSON.stringify({ firstLaunchAt: 'x', trustedFolders: ['/code/app'] }, null, 2)}\n`
    );

    trustScratchFolder(scratchFolder('swift-fox'), { home, env: {} });
    trustScratchFolder(scratchFolder('calm-owl'), { home, env: {} });

    expect(copilotConfig()).toBe(
      `${header}${JSON.stringify({ firstLaunchAt: 'x', trustedFolders: ['/code/app', root] }, null, 2)}\n`
    );
  });

  it('leaves a config.json it cannot read as it is', () => {
    mkdirSync(join(home, '.copilot'));
    for (const content of ['{ "trustedFolders": "/code" }', '{ /* note */ }', '[]']) {
      writeFileSync(join(home, '.copilot', 'config.json'), content);

      trustScratchFolder(scratchFolder('swift-fox'), { home, env: {} });

      expect(copilotConfig()).toBe(content);
    }
  });

  it('trusts in COPILOT_HOME when that is set', () => {
    const copilotHome = join(home, 'copilot-home');
    mkdirSync(copilotHome);
    writeFileSync(join(copilotHome, 'config.json'), '{}');

    trustScratchFolder(scratchFolder('swift-fox'), { home, env: { COPILOT_HOME: copilotHome } });

    expect(JSON.parse(readFileSync(join(copilotHome, 'config.json'), 'utf-8'))).toEqual({
      trustedFolders: [root],
    });
  });

  it('leaves Copilot alone when it has no config.json', () => {
    mkdirSync(join(home, '.copilot'));

    trustScratchFolder(scratchFolder('swift-fox'), { home, env: {} });

    expect(existsSync(join(home, '.copilot', 'config.json'))).toBe(false);
  });
});

it('trusts nothing in WSL mode, whose agents read their config from WSL', () => {
  wsl.mode = true;
  writeFileSync(join(home, '.claude.json'), '{}');
  mkdirSync(join(home, '.copilot'));
  writeFileSync(join(home, '.copilot', 'config.json'), '{}');

  trustScratchFolder(scratchFolder('swift-fox'), { home, env: {} });

  expect(readFileSync(join(home, '.claude.json'), 'utf-8')).toBe('{}');
  expect(readFileSync(join(home, '.copilot', 'config.json'), 'utf-8')).toBe('{}');
});
