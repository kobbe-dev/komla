import { execFileSync } from 'child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'os';
import { join } from 'path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { claudeProjectFolderName } from '../../../../src/main/services/workspace-move/agent-sessions';
import {
  antigravityWorkspaceUri,
  localMachine,
  sshMachine,
} from '../../../../src/main/services/workspace-move/machines';
import {
  continuePrompt,
  moveBlocker,
  WorkspaceMove,
  type WorkspaceMoveDependencies,
  type WorkspaceMoveEvent,
} from '../../../../src/main/services/workspace-move/workspace-move';

import { shellTransport } from './shell-transport';

import type { AgentPreset } from '../../../../src/shared/types/agent-preset';
import type { CreateWorkspaceParams, Workspace } from '../../../../src/shared/types/workspace';

const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
}

const claudePreset = {
  id: 'claude',
  name: 'Claude Code',
  openCommand: 'claude {{launchMode}}',
  continueCommand: 'claude --resume {{launchMode}}',
} as AgentPreset;

// Built once and copied for each test: starting git eight times over for every test was slow
// enough on Windows to time the setup out.
let template: string;
let root: string;
let origin: string;
let laptopHome: string;
let serverHome: string;
let source: Workspace;

beforeAll(() => {
  template = mkdtempSync(join(tmpdir(), 'komla-move-template-'));
  const bare = join(template, 'origin.git');
  git(template, 'init', '--bare', '-b', 'main', bare);
  const folder = join(template, 'laptop', 'app');
  git(template, 'clone', '-c', 'core.autocrlf=false', bare, folder);
  writeFileSync(join(folder, 'README.md'), 'hello\n');
  git(folder, 'add', '.');
  git(folder, 'commit', '-m', 'initial');
  git(folder, 'push', 'origin', 'main');
  git(folder, 'checkout', '-b', 'feature');
});

afterAll(() => {
  rmSync(template, { recursive: true, force: true, maxRetries: 5 });
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'komla-move-'));
  cpSync(template, root, { recursive: true, preserveTimestamps: true });
  origin = join(root, 'origin.git');
  laptopHome = join(root, 'laptop');
  serverHome = join(root, 'server');
  mkdirSync(serverHome);
  const folder = join(laptopHome, 'app');
  git(folder, 'remote', 'set-url', 'origin', origin);
  writeFileSync(join(folder, 'README.md'), 'hello\nwork in progress\n');
  const claudeFolder = join(laptopHome, '.claude/projects', claudeProjectFolderName(folder));
  mkdirSync(claudeFolder, { recursive: true });
  writeFileSync(join(claudeFolder, `${SESSION}.jsonl`), `${JSON.stringify({ cwd: folder })}\n`);
  source = {
    id: 'ws-1',
    name: 'feature',
    customName: 'Fix the login',
    workingDirectory: folder,
    branchName: 'feature',
    isWorktree: true,
    projectId: 'project-1',
    presetId: 'claude',
    launchModeId: null,
    status: 'active',
    terminals: [{ id: 'term-1' }],
  } as unknown as Workspace;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

function machine(name: string, home: string) {
  const machineEnv = { ...env, HOME: home };
  delete machineEnv.CLAUDE_CONFIG_DIR;
  delete machineEnv.CODEX_HOME;
  delete machineEnv.ANTIGRAVITY_APP_DATA_DIR;
  return sshMachine(name, shellTransport(machineEnv));
}

function setup(overrides: Partial<WorkspaceMoveDependencies> = {}) {
  const events: WorkspaceMoveEvent[] = [];
  const calls: string[] = [];
  const created: { params?: CreateWorkspaceParams; command?: string; workspace?: Workspace } = {};
  const workspaces = new Map([[source.id, source]]);
  const deps: WorkspaceMoveDependencies = {
    getWorkspace: (id) => workspaces.get(id),
    machineOf: () => machine('laptop', laptopHome),
    machineFor: () => machine('build-box', serverHome),
    presetOf: () => claudePreset,
    executableOf: (preset) => preset.openCommand.split(' ')[0],
    continueCommand: (preset) => preset.continueCommand!.replace(' {{launchMode}}', ''),
    isAgentTurnActive: () => false,
    earlierCopies: () => [],
    removeEarlierCopy: vi.fn(async () => {}),
    stop: async () => {
      calls.push('stop');
    },
    restart: async () => {
      calls.push('restart');
    },
    markMoved: (from, to) => {
      calls.push(`mark ${from.id} → ${to.id}`);
    },
    create: async (params) => {
      calls.push('create');
      created.params = params;
      const folder = join(serverHome, 'worktrees', 'feature');
      git(root, 'clone', '--quiet', '-c', 'core.autocrlf=false', origin, folder);
      git(folder, 'checkout', '-b', params.branchName!);
      const workspace = { ...source, id: 'ws-2', workingDirectory: folder } as Workspace;
      created.command = await params.beforeTerminalsStart?.(workspace);
      workspaces.set(workspace.id, workspace);
      created.workspace = workspace;
      return workspace;
    },
    discardUnpublished: vi.fn(async () => {}),
    publish: (event) => events.push(event),
    sleep: async () => {},
    ...overrides,
  };
  return { move: new WorkspaceMove(deps), deps, events, calls, created };
}

describe('WorkspaceMove', () => {
  it('stops the workspace, carries it, and resumes its agent there', async () => {
    const { move, events, calls, created } = setup();

    const moved = await move.move(source.id, { kind: 'ssh', hostId: 'build-box' });

    expect(calls).toEqual(['stop', 'create', 'mark ws-1 → ws-2']);
    expect(moved.id).toBe('ws-2');
    const folder = moved.workingDirectory;
    expect(readFileSync(join(folder, 'README.md'), 'utf8')).toBe('hello\nwork in progress\n');
    expect(created.command).toBe(`claude --resume ${SESSION}`);
    expect(created.params).toMatchObject({
      mode: 'worktree',
      projectId: 'project-1',
      branchName: 'feature',
      useExactBranchName: true,
      environment: { kind: 'ssh', hostId: 'build-box' },
      customName: 'Fix the login',
      presetId: 'claude',
      sharesBranchWith: ['ws-1'],
    });
    expect(created.params).not.toHaveProperty('checkoutExistingBranch');
    expect(
      readFileSync(
        join(serverHome, '.claude/projects', claudeProjectFolderName(folder), `${SESSION}.jsonl`),
        'utf8'
      )
    ).toBe(`${JSON.stringify({ cwd: folder })}\n`);
    expect(events.map((event) => event.phase)).toEqual(['started', 'moved']);
    expect(events[1]).toMatchObject({
      workspaceId: 'ws-1',
      title: 'Fix the login',
      target: 'build-box',
      movedToWorkspaceId: 'ws-2',
      requester: 'user',
    });
  });

  it('resumes an agent that ran in Agent Chat in a chat there, beside a shell', async () => {
    source.agentInChat = true;
    const { move, events, created } = setup();

    await move.move(source.id, { kind: 'ssh', hostId: 'build-box' });

    expect(created.command).toBeUndefined();
    expect(created.params?.chatSession).toEqual({ agent: 'claude', sessionId: SESSION });
    expect(events.at(-1)?.conversationNote).toBeUndefined();
  });

  it("stops the chats before it carries them, and resumes the chat's own session", async () => {
    source.agentInChat = true;
    const stopChats = vi.fn(() => [
      { agent: 'claude' as const, sessionId: 'chat-session' },
      { agent: 'codex' as const, sessionId: 'other' },
    ]);
    const { move, calls, created } = setup({
      stopChats: async (id) => {
        calls.push('stop chats');
        return stopChats(id);
      },
    });

    await move.move(source.id, { kind: 'ssh', hostId: 'build-box' });

    expect(calls.slice(0, 3)).toEqual(['stop', 'stop chats', 'create']);
    expect(stopChats).toHaveBeenCalledWith('ws-1');
    expect(created.params?.chatSession).toEqual({ agent: 'claude', sessionId: 'chat-session' });
  });

  it('tells an agent whose turn the move cut short to carry on', async () => {
    const { move, created } = setup({ isAgentTurnActive: (id) => id === 'term-1' });

    const moved = await move.move(source.id, { kind: 'ssh', hostId: 'build-box' });

    const prompt = continuePrompt('laptop', 'build-box', moved.workingDirectory);
    expect(created.command).toBe(
      `claude --resume ${SESSION} -- '${prompt.replace(/'/g, `'"'"'`)}'`
    );
  });

  it('carries an Antigravity CLI session and uses -i when continuing a cut-short turn', async () => {
    const agyPreset = {
      id: 'agy',
      name: 'Antigravity CLI',
      openCommand: 'agy {{launchMode}}',
      continueCommand: 'agy --continue {{launchMode}}',
    } as AgentPreset;
    const agyHome = join(laptopHome, '.gemini/antigravity-cli');
    mkdirSync(join(agyHome, 'conversations'), { recursive: true });
    const summaries = new DatabaseSync(join(agyHome, 'conversation_summaries.db'));
    summaries.exec(
      'CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, workspace_uris TEXT NOT NULL)'
    );
    summaries
      .prepare('INSERT INTO conversation_summaries (conversation_id, workspace_uris) VALUES (?, ?)')
      .run(SESSION, JSON.stringify([antigravityWorkspaceUri(source.workingDirectory, true)]));
    summaries.close();
    const convDb = new DatabaseSync(join(agyHome, 'conversations', `${SESSION}.db`));
    convDb.exec('CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB)');
    convDb
      .prepare('INSERT INTO trajectory_metadata_blob (id, data) VALUES (?, ?)')
      .run('main', Buffer.from([]));
    convDb.close();

    const { move, created, events } = setup({
      presetOf: () => agyPreset,
      isAgentTurnActive: (id) => id === 'term-1',
    });

    const moved = await move.move(source.id, { kind: 'ssh', hostId: 'build-box' });

    const prompt = continuePrompt('laptop', 'build-box', moved.workingDirectory);
    expect(created.command).toBe(`agy --resume ${SESSION} -i '${prompt.replace(/'/g, `'"'"'`)}'`);
    expect(
      existsSync(join(serverHome, '.gemini/antigravity-cli/conversations', `${SESSION}.db`))
    ).toBe(true);
    expect(events.at(-1)?.conversationNote).toBeUndefined();
  });

  it('tells an agent that asked mid-turn to carry on, and not one that had finished', async () => {
    const midTurn = setup();
    await midTurn.move.move(
      source.id,
      { kind: 'ssh', hostId: 'build-box' },
      { requester: 'agent', cutShort: true }
    );
    expect(midTurn.created.command).toContain(' -- ');

    rmSync(join(serverHome, 'worktrees'), { recursive: true, force: true, maxRetries: 5 });
    const idle = setup({ isAgentTurnActive: () => true });
    await idle.move.move(
      source.id,
      { kind: 'ssh', hostId: 'build-box' },
      { requester: 'agent', cutShort: false }
    );
    expect(idle.created.command).toBe(`claude --resume ${SESSION}`);
  });

  it('comes back to a machine on its own branch, deleting the copy the Trash kept', async () => {
    const earlier = { ...source, id: 'ws-0', status: 'trashed' } as Workspace;
    const calls: string[] = [];
    const { move, created } = setup({
      earlierCopies: () => [earlier],
      removeEarlierCopy: async (copy) => {
        calls.push(`remove ${copy.id}`);
      },
    });

    await move.move(source.id, { kind: 'ssh', hostId: 'build-box' });

    expect(calls).toEqual(['remove ws-0']);
    expect(created.params).toMatchObject({
      branchName: 'feature',
      sharesBranchWith: ['ws-1', 'ws-0'],
      checkoutExistingBranch: true,
    });
  });

  it('refuses before stopping anything: merge conflicts, a stopped turn, unsaved files', async () => {
    const conflicted = setup({
      machineOf: () => {
        const from = machine('laptop', laptopHome);
        return {
          ...from,
          git: async (cwd, args, env) =>
            args[0] === 'ls-files' ? 'U file.txt' : from.git(cwd, args, env),
        };
      },
    });
    await expect(
      conflicted.move.move(source.id, { kind: 'ssh', hostId: 'build-box' })
    ).rejects.toThrow(/unresolved merge conflicts/);
    expect(conflicted.calls).toEqual([]);

    const stopped = setup();
    await expect(
      stopped.move.move(
        source.id,
        { kind: 'ssh', hostId: 'build-box' },
        { requester: 'agent', refusal: 'Its turn was interrupted before it finished.' }
      )
    ).rejects.toThrow('interrupted');
    expect(stopped.calls).toEqual([]);
    expect(stopped.events).toEqual([expect.objectContaining({ phase: 'refused' })]);

    const unsaved = setup({ unsavedFilesBlocker: () => 'Its window has unsaved files: a.ts.' });
    await expect(
      unsaved.move.move(source.id, { kind: 'ssh', hostId: 'build-box' }, { requester: 'agent' })
    ).rejects.toThrow('unsaved files');
    expect(unsaved.calls).toEqual([]);
  });

  it('keeps the workspace in the shared set while it moves', async () => {
    const moving = new Set<string>();
    let seen = false;
    const { move } = setup({
      moving,
      stop: async () => {
        seen = moving.has(source.id);
      },
    });
    await move.move(source.id, { kind: 'ssh', hostId: 'build-box' });
    expect(seen).toBe(true);
    expect(moving.size).toBe(0);
  });

  it("starts the agent afresh where its conversations can't be reached, and says why", async () => {
    const { move, events, created } = setup({
      machineOf: () => ({
        ...machine('this computer', laptopHome),
        conversationsUnreachable: "Komla can't reach conversations of agents that run in WSL yet,",
      }),
    });
    await move.move(source.id, { kind: 'ssh', hostId: 'build-box' });
    expect(created.command).toBeUndefined();
    expect(events.at(-1)?.conversationNote).toBe(
      "Komla can't reach conversations of agents that run in WSL yet, so Claude Code starts a new conversation."
    );
  });

  it("starts an agent whose conversation it can't carry afresh, and says so", async () => {
    const { move, events, created } = setup({
      presetOf: () => ({ ...claudePreset, name: 'Gemini', openCommand: 'gemini' }),
    });

    await move.move(source.id, { kind: 'ssh', hostId: 'build-box' });

    expect(created.command).toBeUndefined();
    expect(events.at(-1)?.conversationNote).toMatch(/Gemini starts a new one/);
  });

  it('discards the half-made workspace when filling it fails, and says why', async () => {
    const discard = vi.fn(async () => {});
    const { move, events, created } = setup({
      discardUnpublished: discard,
      machineFor: () => {
        const target = machine('build-box', serverHome);
        return { ...target, upload: async () => Promise.reject(new Error('disk full')) };
      },
    });

    await expect(move.move(source.id, { kind: 'ssh', hostId: 'build-box' })).rejects.toThrow(
      'disk full'
    );
    expect(created.workspace).toBeUndefined();
    expect(discard).toHaveBeenCalledWith(expect.objectContaining({ id: 'ws-2' }));
    expect(events.at(-1)).toMatchObject({ phase: 'failed', error: 'disk full' });
    // Nothing of the snapshot stays in the source.
    expect(git(source.workingDirectory, 'for-each-ref', 'refs/komla')).toBe('');
  });

  it('works in the folder on each machine, not the ssh:// address of an SSH workspace', async () => {
    const folder = source.workingDirectory;
    source = {
      ...source,
      workingDirectory: `ssh://laptop-host${folder}`,
      backend: { kind: 'ssh', hostId: 'laptop-host', remoteDirectory: folder },
    } as unknown as Workspace;
    const { move, created } = setup({
      create: async (params) => {
        const to = join(serverHome, 'worktrees', 'feature');
        git(root, 'clone', '--quiet', '-c', 'core.autocrlf=false', origin, to);
        git(to, 'checkout', '-b', params.branchName!);
        const workspace = {
          ...source,
          id: 'ws-2',
          workingDirectory: `ssh://build-box${to}`,
          backend: { kind: 'ssh', hostId: 'build-box', remoteDirectory: to },
        } as unknown as Workspace;
        created.command = await params.beforeTerminalsStart?.(workspace);
        return workspace;
      },
    });

    await move.move(source.id, { kind: 'ssh', hostId: 'build-box' });

    const to = join(serverHome, 'worktrees', 'feature');
    expect(readFileSync(join(to, 'README.md'), 'utf8')).toBe('hello\nwork in progress\n');
    expect(created.command).toBe(`claude --resume ${SESSION}`);
    expect(
      readFileSync(
        join(serverHome, '.claude/projects', claudeProjectFolderName(to), `${SESSION}.jsonl`),
        'utf8'
      )
    ).toBe(`${JSON.stringify({ cwd: to })}\n`);
  });

  it('starts the workspace again where it was when the move fails after stopping it', async () => {
    const { move, calls } = setup({
      create: async () => Promise.reject(new Error('No Git remote')),
    });
    await expect(move.move(source.id, { kind: 'ssh', hostId: 'build-box' })).rejects.toThrow(
      'No Git remote'
    );
    expect(calls).toEqual(['stop', 'restart']);
  });

  it('refuses a worktree off its branch, as mid-rebase, before stopping it', async () => {
    git(source.workingDirectory, 'checkout', '--quiet', '--detach');
    const { move, calls } = setup();
    await expect(move.move(source.id, { kind: 'ssh', hostId: 'build-box' })).rejects.toThrow(
      /isn't on its branch feature/
    );
    expect(calls).toEqual([]);
  });

  it("resumes with the continue command when it can't take a session id", async () => {
    const { move, created } = setup({ continueCommand: () => 'claude --continue' });
    await move.move(source.id, { kind: 'ssh', hostId: 'build-box' });
    expect(created.command).toBe('claude --continue');
  });

  it("doesn't stop anything when the target can't be reached", async () => {
    const { move, calls } = setup({
      machineFor: () => ({
        ...machine('build-box', serverHome),
        agentHomes: async () => Promise.reject(new Error('Connection refused')),
      }),
    });
    await expect(move.move(source.id, { kind: 'ssh', hostId: 'build-box' })).rejects.toThrow(
      'Connection refused'
    );
    expect(calls).toEqual([]);
  });

  it('says a move that never started was refused, apart from a failed one', async () => {
    const { move, events, calls } = setup({
      machineFor: () => {
        throw new Error('That SSH host is no longer configured.');
      },
    });
    await expect(move.move(source.id, { kind: 'ssh', hostId: 'gone' })).rejects.toThrow(
      'no longer configured'
    );
    expect(calls).toEqual([]);
    expect(events).toEqual([
      expect.objectContaining({
        phase: 'refused',
        error: 'That SSH host is no longer configured.',
      }),
    ]);
  });

  it('refuses a workspace already there, or one with no branch to carry', () => {
    const { move } = setup();
    expect(() => move.check(source.id, { kind: 'local' })).toThrow('It is already there.');
    expect(moveBlocker({ ...source, provisioning: true } as Workspace)).toBe(
      'It is still being created.'
    );
    expect(moveBlocker({ ...source, isWorktree: false }, { kind: 'ssh', hostId: 'h' })).toMatch(
      /branch of a Git project/
    );
    expect(moveBlocker({ ...source, status: 'trashed' })).toBe('It is in the Trash.');
  });
});

describe('WorkspaceMove of a scratch workspace', () => {
  let folder: string;

  beforeEach(() => {
    // A scratch folder: no repository, project or branch, and a conversation of its own.
    folder = join(laptopHome, 'scratch', 'swift-fox');
    mkdirSync(join(folder, 'src', 'node_modules', 'left'), { recursive: true });
    mkdirSync(join(folder, 'node_modules', 'left'), { recursive: true });
    mkdirSync(join(folder, '.venv'), { recursive: true });
    writeFileSync(join(folder, 'notes.md'), 'draft\n');
    writeFileSync(join(folder, 'src', 'index.js'), 'console.log(1)\n');
    writeFileSync(join(folder, 'src', 'node_modules', 'left', 'index.js'), '');
    writeFileSync(join(folder, 'node_modules', 'left', 'index.js'), '');
    writeFileSync(join(folder, '.venv', 'pyvenv.cfg'), '');
    writeFileSync(join(folder, 'run.sh'), '#!/bin/sh\necho hi\n');
    chmodSync(join(folder, 'run.sh'), 0o755);
    const claudeFolder = join(laptopHome, '.claude/projects', claudeProjectFolderName(folder));
    mkdirSync(claudeFolder, { recursive: true });
    writeFileSync(join(claudeFolder, `${SESSION}.jsonl`), `${JSON.stringify({ cwd: folder })}\n`);
    source = {
      id: 'ws-1',
      name: 'Swift Fox',
      workingDirectory: folder,
      isWorktree: false,
      projectId: null,
      scratch: true,
      presetId: 'claude',
      launchModeId: null,
      status: 'active',
      terminals: [{ id: 'term-1' }],
    } as unknown as Workspace;
  });

  function scratchSetup(overrides: Partial<WorkspaceMoveDependencies> = {}) {
    const earlierCopies = vi.fn(() => [source]);
    const result = setup({
      earlierCopies,
      create: async (params) => {
        result.calls.push('create');
        result.created.params = params;
        // Komla makes a new, empty scratch folder there.
        const to = join(serverHome, 'scratch', 'calm-owl');
        mkdirSync(to, { recursive: true });
        const workspace = { ...source, id: 'ws-2', workingDirectory: to } as Workspace;
        result.created.command = await params.beforeTerminalsStart?.(workspace);
        result.created.workspace = workspace;
        return workspace;
      },
      ...overrides,
    });
    return { ...result, earlierCopies };
  }

  it('copies its files to a new scratch folder there, leaving installed folders behind', async () => {
    const { move, calls, created, earlierCopies } = scratchSetup();

    const moved = await move.move(source.id, { kind: 'ssh', hostId: 'build-box' });

    expect(calls).toEqual(['stop', 'create', 'mark ws-1 → ws-2']);
    const to = moved.workingDirectory;
    expect(readFileSync(join(to, 'notes.md'), 'utf8')).toBe('draft\n');
    expect(readFileSync(join(to, 'src', 'index.js'), 'utf8')).toBe('console.log(1)\n');
    // Windows keeps no execute bit.
    if (process.platform !== 'win32') expect(statSync(join(to, 'run.sh')).mode & 0o100).toBe(0o100);
    expect(existsSync(join(to, 'node_modules'))).toBe(false);
    expect(existsSync(join(to, 'src', 'node_modules'))).toBe(false);
    expect(existsSync(join(to, '.venv'))).toBe(false);
    expect(created.params).toMatchObject({
      mode: 'directory',
      scratch: true,
      name: 'Swift Fox',
      environment: { kind: 'ssh', hostId: 'build-box' },
      presetId: 'claude',
    });
    expect(created.params).not.toHaveProperty('projectId');
    expect(created.params).not.toHaveProperty('branchName');
    // A new scratch folder is no copy's, so none is deleted for it.
    expect(earlierCopies).not.toHaveBeenCalled();
    expect(created.command).toBe(`claude --resume ${SESSION}`);
    expect(
      readFileSync(
        join(serverHome, '.claude/projects', claudeProjectFolderName(to), `${SESSION}.jsonl`),
        'utf8'
      )
    ).toBe(`${JSON.stringify({ cwd: to })}\n`);
  });

  it('tells an agent cut short which folders stayed behind', async () => {
    const { move, created } = scratchSetup({ isAgentTurnActive: () => true });

    const moved = await move.move(source.id, { kind: 'ssh', hostId: 'build-box' });

    const prompt = continuePrompt('laptop', 'build-box', moved.workingDirectory, true);
    expect(prompt).toContain('node_modules');
    expect(created.command).toBe(
      `claude --resume ${SESSION} -- '${prompt.replace(/'/g, `'"'"'`)}'`
    );
  });

  it('starts it again where it was when its folder is gone', async () => {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
    const { move, calls } = scratchSetup();

    await expect(move.move(source.id, { kind: 'ssh', hostId: 'build-box' })).rejects.toThrow(
      'Its folder is no longer on laptop.'
    );
    expect(calls).toEqual(['stop', 'restart']);
  });

  it('can move, as a workspace with no branch otherwise can not', () => {
    expect(moveBlocker(source, { kind: 'ssh', hostId: 'build-box' })).toBeUndefined();
    expect(moveBlocker(source, { kind: 'local' })).toBe('It is already there.');
  });
});

describe('localMachine exportFiles', () => {
  it('leaves behind what is named in exclude, at any depth, and links', async () => {
    const from = join(root, 'from');
    mkdirSync(join(from, 'a', 'node_modules'), { recursive: true });
    writeFileSync(join(from, 'a', 'kept.txt'), 'kept');
    writeFileSync(join(from, 'a', 'node_modules', 'gone.txt'), '');
    const to = join(root, 'to');

    expect(await localMachine().exportFiles(from, ['.'], to, ['node_modules'])).toBe(true);

    expect(readFileSync(join(to, 'a', 'kept.txt'), 'utf8')).toBe('kept');
    expect(existsSync(join(to, 'a', 'node_modules'))).toBe(false);
    expect(await localMachine().exportFiles(join(root, 'missing'), ['.'], to)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('skips pipes and sockets, which cp refuses', async () => {
    const from = join(root, 'from');
    mkdirSync(from, { recursive: true });
    writeFileSync(join(from, 'kept.txt'), 'kept');
    execFileSync('mkfifo', [join(from, 'pipe')]);
    const to = join(root, 'to');

    expect(await localMachine().exportFiles(from, ['.'], to)).toBe(true);

    expect(readFileSync(join(to, 'kept.txt'), 'utf8')).toBe('kept');
    expect(existsSync(join(to, 'pipe'))).toBe(false);
  });
});

describe('sshMachine exportFiles', () => {
  it('copies each hard link of a file, as tar sends the later ones as links', async () => {
    const from = join(root, 'from');
    mkdirSync(join(from, 'a'), { recursive: true });
    mkdirSync(join(from, 'b'), { recursive: true });
    writeFileSync(join(from, 'a', 'object'), 'blob');
    linkSync(join(from, 'a', 'object'), join(from, 'b', 'object'));
    const to = join(root, 'to');

    expect(await machine('host', serverHome).exportFiles(from, ['.'], to)).toBe(true);

    expect(readFileSync(join(to, 'a', 'object'), 'utf8')).toBe('blob');
    expect(readFileSync(join(to, 'b', 'object'), 'utf8')).toBe('blob');
  });

  it('refuses an archive whose hard links would unpack past the limit', async () => {
    const from = join(root, 'from');
    mkdirSync(from, { recursive: true });
    // Compresses to almost nothing, and 200 links make 2 GB of copies.
    writeFileSync(join(from, 'big'), Buffer.alloc(10 * 1024 * 1024));
    for (let i = 0; i < 200; i++) linkSync(join(from, 'big'), join(from, `link-${i}`));

    await expect(
      machine('host', serverHome).exportFiles(from, ['.'], join(root, 'to'))
    ).rejects.toThrow('more than 256 MB');
  });
});
