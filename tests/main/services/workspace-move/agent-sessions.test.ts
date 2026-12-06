import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  carriedAgent,
  claudeProjectFolderName,
  collectAgentSessions,
  latestSessionId,
  placeAgentSessions,
  resumeSessionCommand,
  rewriteSessionPaths,
} from '../../../../src/main/services/workspace-move/agent-sessions';
import {
  localMachine,
  sshMachine,
  type MoveMachine,
} from '../../../../src/main/services/workspace-move/machines';
import { shellTransport } from './shell-transport';

const CLAUDE_SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
const OLDER_CLAUDE_SESSION = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CODEX_SESSION = '01a234bd-ea09-7242-9a8c-c6c6ef16ffa9';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'komla-move-sessions-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A host whose home is a folder of its own, so two of them are two machines. */
function host(name: string): { machine: MoveMachine; home: string } {
  const home = join(root, name);
  mkdirSync(home, { recursive: true });
  const env = { ...process.env, HOME: home };
  delete env.CLAUDE_CONFIG_DIR;
  delete env.CODEX_HOME;
  return { machine: sshMachine(name, shellTransport(env)), home };
}

function write(path: string, text: string, mtime?: number): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
  if (mtime) utimesSync(path, mtime, mtime);
}

describe('carrying conversations between machines', () => {
  it('brings Claude Code and Codex sessions to the new folder, pointing at it', async () => {
    const from = host('laptop');
    const to = host('server');
    const oldFolder = '/home/me/worktrees/app/feature';
    const newFolder = '/srv/komla/worktrees/app/feature';
    const claudeFolder = join(from.home, '.claude/projects', claudeProjectFolderName(oldFolder));
    write(
      join(claudeFolder, `${CLAUDE_SESSION}.jsonl`),
      `{"cwd":"${oldFolder}","message":"edited ${oldFolder}/src/a.ts, not ${oldFolder}2"}\n`,
      2_000_000
    );
    write(join(claudeFolder, `${OLDER_CLAUDE_SESSION}.jsonl`), '{"cwd":"x"}\n', 1_000_000);
    write(join(claudeFolder, 'memory/MEMORY.md'), 'remember this\n');
    write(
      join(
        from.home,
        `.codex/sessions/2026/12/02/rollout-2026-12-02T03-13-11-${CODEX_SESSION}.jsonl`
      ),
      `{"type":"session_meta","payload":{"id":"${CODEX_SESSION}","cwd":"${oldFolder}"}}\n{"x":1}\n`
    );
    write(
      join(from.home, '.codex/sessions/2026/12/02/rollout-2026-12-02T04-00-00-other.jsonl'),
      '{"type":"session_meta","payload":{"cwd":"/somewhere/else"}}\n'
    );

    const collected = await collectAgentSessions(from.machine, oldFolder, join(root, 'carry'));
    expect(collected).toMatchObject({ claude: true, codex: true });
    expect(await latestSessionId(collected, 'claude')).toBe(CLAUDE_SESSION);
    expect(await latestSessionId(collected, 'codex')).toBe(CODEX_SESSION);

    await rewriteSessionPaths(collected, oldFolder, newFolder);
    // Rewriting keeps the times, by which the latest session is found.
    expect(await latestSessionId(collected, 'claude')).toBe(CLAUDE_SESSION);
    await placeAgentSessions(to.machine, collected, newFolder);

    const placed = join(to.home, '.claude/projects', claudeProjectFolderName(newFolder));
    expect(readFileSync(join(placed, `${CLAUDE_SESSION}.jsonl`), 'utf8')).toBe(
      `{"cwd":"${newFolder}","message":"edited ${newFolder}/src/a.ts, not ${oldFolder}2"}\n`
    );
    expect(readFileSync(join(placed, 'memory/MEMORY.md'), 'utf8')).toBe('remember this\n');
    expect(
      readFileSync(
        join(
          to.home,
          `.codex/sessions/2026/12/02/rollout-2026-12-02T03-13-11-${CODEX_SESSION}.jsonl`
        ),
        'utf8'
      )
    ).toContain(`"cwd":"${newFolder}"`);
    // Only this folder's Codex sessions come along.
    expect(() =>
      readFileSync(
        join(to.home, '.codex/sessions/2026/12/02/rollout-2026-12-02T04-00-00-other.jsonl')
      )
    ).toThrow();
  });

  it('takes them from this computer, where Claude Code and Codex may keep their own folders', async () => {
    const saved = { claude: process.env.CLAUDE_CONFIG_DIR, codex: process.env.CODEX_HOME };
    process.env.CLAUDE_CONFIG_DIR = join(root, 'claude-config');
    process.env.CODEX_HOME = join(root, 'codex-home');
    try {
      const folder = '/Users/me/work/app';
      write(
        join(
          root,
          'claude-config/projects',
          claudeProjectFolderName(folder),
          `${CLAUDE_SESSION}.jsonl`
        ),
        `{"cwd":"${folder}"}\n`
      );
      write(
        join(
          root,
          `codex-home/sessions/2026/12/06/rollout-2026-12-06T01-00-00-${CODEX_SESSION}.jsonl`
        ),
        `{"type":"session_meta","payload":{"cwd":"${folder}"}}\n`
      );
      const collected = await collectAgentSessions(localMachine(), folder, join(root, 'carry'));
      expect(collected).toMatchObject({ claude: true, codex: true });
      expect(await latestSessionId(collected, 'claude')).toBe(CLAUDE_SESSION);
      expect(await latestSessionId(collected, 'codex')).toBe(CODEX_SESSION);
    } finally {
      for (const [key, value] of [
        ['CLAUDE_CONFIG_DIR', saved.claude],
        ['CODEX_HOME', saved.codex],
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("never resumes a session whose name isn't a session id", async () => {
    const from = host('laptop');
    const folder = '/home/me/app';
    const claudeFolder = join(from.home, '.claude/projects', claudeProjectFolderName(folder));
    write(join(claudeFolder, `${CLAUDE_SESSION}.jsonl`), '{}\n', 1_000_000);
    write(join(claudeFolder, '--dangerously-skip-permissions.jsonl'), '{}\n', 9_000_000);
    const collected = await collectAgentSessions(from.machine, folder, join(root, 'carry'));
    expect(await latestSessionId(collected, 'claude')).toBe(CLAUDE_SESSION);
  });

  it('skips symlinks inside session folders when carrying from an SSH host', async () => {
    const from = host('box');
    const folder = '/home/dev/app';
    const claudeFolder = join(from.home, '.claude/projects', claudeProjectFolderName(folder));
    write(join(claudeFolder, `${CLAUDE_SESSION}.jsonl`), `{"cwd":"${folder}"}\n`, 1_000_000);
    mkdirSync(join(claudeFolder, 'memory'), { recursive: true });
    symlinkSync('/etc/passwd', join(claudeFolder, 'memory/MEMORY.md'));

    const carry = join(root, 'carry-symlink');
    const collected = await collectAgentSessions(from.machine, folder, carry);
    expect(collected.claude).toBe(true);
    expect(existsSync(join(carry, 'claude', `${CLAUDE_SESSION}.jsonl`))).toBe(true);
    expect(existsSync(join(carry, 'claude', 'memory', 'MEMORY.md'))).toBe(false);
  });

  it('carries nothing when the agents never worked there', async () => {
    const from = host('laptop');
    const collected = await collectAgentSessions(from.machine, '/nowhere', join(root, 'carry'));
    expect(collected).toMatchObject({ claude: false, codex: false });
    expect(await latestSessionId(collected, 'claude')).toBeUndefined();
  });
});

describe('claudeProjectFolderName', () => {
  it('names the folder as Claude Code does', () => {
    expect(claudeProjectFolderName('/home/agent/.komla/worktrees/komla/this-would-be-a-nice')).toBe(
      '-home-agent--komla-worktrees-komla-this-would-be-a-nice'
    );
    expect(claudeProjectFolderName('C:\\Users\\me\\repo')).toBe('C--Users-me-repo');
  });
});

describe('carriedAgent', () => {
  it('knows Claude Code and Codex by their program, wherever it is', () => {
    expect(carriedAgent('claude')).toBe('claude');
    expect(carriedAgent('/usr/local/bin/codex')).toBe('codex');
    expect(carriedAgent('C:\\tools\\Claude.exe')).toBe('claude');
    expect(carriedAgent('gemini')).toBeUndefined();
    expect(carriedAgent(undefined)).toBeUndefined();
  });
});

describe('resumeSessionCommand', () => {
  it("puts the session right after Claude Code's --resume", () => {
    expect(
      resumeSessionCommand('claude --resume --permission-mode plan', 'claude', CLAUDE_SESSION)
    ).toBe(`claude --resume ${CLAUDE_SESSION} --permission-mode plan`);
  });

  it("puts the session right after Codex's resume", () => {
    expect(resumeSessionCommand('codex resume --sandbox read-only', 'codex', CODEX_SESSION)).toBe(
      `codex resume ${CODEX_SESSION} --sandbox read-only`
    );
  });

  it("gives up on a command that doesn't resume, or an id that isn't one", () => {
    expect(resumeSessionCommand('claude --continue', 'claude', CLAUDE_SESSION)).toBeUndefined();
    expect(resumeSessionCommand('claude --resume', 'claude', '$(rm -rf ~)')).toBeUndefined();
    // A name a host planted could otherwise reach the agent's command line as an option.
    expect(
      resumeSessionCommand('claude --resume', 'claude', '--dangerously-skip-permissions')
    ).toBeUndefined();
  });
});
