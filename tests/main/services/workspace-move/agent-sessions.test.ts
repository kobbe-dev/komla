import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import { DatabaseSync } from 'node:sqlite';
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
  rewriteProtobufUri,
  rewriteSessionPaths,
} from '../../../../src/main/services/workspace-move/agent-sessions';
import {
  antigravityWorkspaceUri,
  localMachine,
  sshMachine,
  type MoveMachine,
} from '../../../../src/main/services/workspace-move/machines';
import { shellTransport } from './shell-transport';

const CLAUDE_SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
const OLDER_CLAUDE_SESSION = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CODEX_SESSION = '01a234bd-ea09-7242-9a8c-c6c6ef16ffa9';
const ANTIGRAVITY_SESSION = 'b4429e69-b54b-439a-86de-77d74314d9c3';
const OLDER_ANTIGRAVITY_SESSION = 'da64ca63-541a-49ea-beb4-c077648d399a';
const OTHER_ANTIGRAVITY_SESSION = '628d25ff-a0db-4522-b5fa-6eb3bf8b5274';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'komla-move-sessions-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

/** A host whose home is a folder of its own, so two of them are two machines. */
function host(name: string): { machine: MoveMachine; home: string } {
  const home = join(root, name);
  mkdirSync(home, { recursive: true });
  const env = { ...process.env, HOME: home };
  delete env.CLAUDE_CONFIG_DIR;
  delete env.CODEX_HOME;
  delete env.ANTIGRAVITY_APP_DATA_DIR;
  return { machine: sshMachine(name, shellTransport(env)), home };
}

function encodeVarint(value: number): Buffer {
  const bytes: number[] = [];
  let remaining = value;
  while (remaining >= 0x80) {
    bytes.push((remaining & 0x7f) | 0x80);
    remaining = Math.floor(remaining / 128);
  }
  bytes.push(remaining);
  return Buffer.from(bytes);
}

function pbField(fieldNumber: number, payload: Buffer | string): Buffer {
  const bytes = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
  return Buffer.concat([encodeVarint((fieldNumber << 3) | 2), encodeVarint(bytes.length), bytes]);
}

function writeAntigravitySession(
  antigravityHome: string,
  id: string,
  workspaceFolder: string,
  { title, mtime, wal = false }: { title?: string; mtime?: number; wal?: boolean } = {}
): void {
  const uri = antigravityWorkspaceUri(workspaceFolder, true);
  mkdirSync(join(antigravityHome, 'conversations'), { recursive: true });
  const summaries = new DatabaseSync(join(antigravityHome, 'conversation_summaries.db'));
  // SQLite otherwise flushes to disk several times a write, dozens of times a test, which a
  // Windows CI runner's disk took longer than the test's timeout over.
  summaries.exec('PRAGMA synchronous = OFF');
  summaries.exec(
    'CREATE TABLE IF NOT EXISTS conversation_summaries (conversation_id TEXT PRIMARY KEY, workspace_uris TEXT NOT NULL)'
  );
  summaries
    .prepare(
      'INSERT OR REPLACE INTO conversation_summaries (conversation_id, workspace_uris) VALUES (?, ?)'
    )
    .run(id, JSON.stringify([uri]));
  summaries.close();

  const dbPath = join(antigravityHome, 'conversations', `${id}.db`);
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA synchronous = OFF');
  if (wal) db.exec('PRAGMA journal_mode = WAL');
  db.exec('CREATE TABLE IF NOT EXISTS trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB)');
  const workspaceMsg = Buffer.concat([pbField(1, uri), pbField(2, uri), pbField(4, 'app')]);
  const metaBlob = Buffer.concat([pbField(1, workspaceMsg), pbField(7, uri)]);
  db.prepare('INSERT OR REPLACE INTO trajectory_metadata_blob (id, data) VALUES (?, ?)').run(
    'main',
    metaBlob
  );
  db.close();
  if (mtime) utimesSync(dbPath, mtime, mtime);
  if (title) {
    write(join(antigravityHome, 'annotations', `${id}.pbtxt`), `title:"${title}"`);
  }
  write(
    join(antigravityHome, 'brain', id, '.system_generated/logs/transcript.jsonl'),
    `{"cwd":"${workspaceFolder}"}\n`
  );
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
    expect(collected).toMatchObject({ claude: false, codex: false, antigravity: false });
    expect(await latestSessionId(collected, 'claude')).toBeUndefined();
    expect(await latestSessionId(collected, 'antigravity')).toBeUndefined();
  });

  it('keeps every Antigravity session when the helper prints Windows line endings', async () => {
    const ids = [ANTIGRAVITY_SESSION, OLDER_ANTIGRAVITY_SESSION];
    write(join(root, 'conversation_summaries.db'), '');
    const files = ids.map((id) => `conversations/${id}.db`);
    for (const file of files) write(join(root, file), 'session');
    const transport = shellTransport();
    const machine = sshMachine('box', {
      ...transport,
      run: (command, timeout) =>
        transport.run(`python3() { printf '%s\\r\\n' ${ids.join(' ')}; }\n${command}`, timeout),
    });
    expect(await machine.findAntigravitySessions(root, '/app')).toEqual(files);
  });

  it('brings Antigravity CLI sessions to the new folder and rewrites their workspace URI', async () => {
    const from = host('laptop');
    const to = host('server');
    const oldFolder = '/home/me/worktrees/app/feature';
    const newFolder = '/srv/komla/worktrees/app/much-longer-feature-name';
    const agyHome = join(from.home, '.gemini/antigravity-cli');
    writeAntigravitySession(agyHome, ANTIGRAVITY_SESSION, oldFolder, {
      title: 'Fix login',
      mtime: 2_000_000,
    });
    writeAntigravitySession(agyHome, OLDER_ANTIGRAVITY_SESSION, oldFolder, {
      mtime: 1_000_000,
    });
    writeAntigravitySession(agyHome, OTHER_ANTIGRAVITY_SESSION, '/home/me/worktrees/app/other', {
      mtime: 3_000_000,
    });

    const collected = await collectAgentSessions(from.machine, oldFolder, join(root, 'carry-agy'));
    expect(collected).toMatchObject({ antigravity: true });
    expect(await latestSessionId(collected, 'antigravity')).toBe(ANTIGRAVITY_SESSION);

    await rewriteSessionPaths(collected, oldFolder, newFolder);
    expect(await latestSessionId(collected, 'antigravity')).toBe(ANTIGRAVITY_SESSION);
    await placeAgentSessions(to.machine, collected, newFolder);

    const destHome = join(to.home, '.gemini/antigravity-cli');
    expect(existsSync(join(destHome, 'conversations', `${ANTIGRAVITY_SESSION}.db`))).toBe(true);
    expect(existsSync(join(destHome, 'conversations', `${OLDER_ANTIGRAVITY_SESSION}.db`))).toBe(
      true
    );
    expect(existsSync(join(destHome, 'conversations', `${OTHER_ANTIGRAVITY_SESSION}.db`))).toBe(
      false
    );
    expect(
      readFileSync(join(destHome, 'annotations', `${ANTIGRAVITY_SESSION}.pbtxt`), 'utf8')
    ).toBe('title:"Fix login"');
    expect(
      readFileSync(
        join(destHome, 'brain', ANTIGRAVITY_SESSION, '.system_generated/logs/transcript.jsonl'),
        'utf8'
      )
    ).toBe(`{"cwd":"${newFolder}"}\n`);

    const placedDb = new DatabaseSync(
      join(destHome, 'conversations', `${ANTIGRAVITY_SESSION}.db`),
      { readOnly: true }
    );
    const row = placedDb
      .prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'")
      .get() as { data: Uint8Array };
    placedDb.close();
    const text = Buffer.from(row.data).toString('utf8');
    expect(text).toContain(antigravityWorkspaceUri(newFolder, true));
    expect(text).not.toContain(antigravityWorkspaceUri(oldFolder, true));
  });

  it('takes Antigravity CLI sessions from this computer via ANTIGRAVITY_APP_DATA_DIR and checkpoints live WAL files', async () => {
    const saved = process.env.ANTIGRAVITY_APP_DATA_DIR;
    const agyHome = join(root, 'agy-home');
    process.env.ANTIGRAVITY_APP_DATA_DIR = agyHome;
    let reader: DatabaseSync | undefined;
    try {
      const folder = '/Users/me/work/app';
      writeAntigravitySession(agyHome, ANTIGRAVITY_SESSION, folder, {
        title: 'Local task',
        wal: true,
      });
      const dbPath = join(agyHome, 'conversations', `${ANTIGRAVITY_SESSION}.db`);
      // Hold a read transaction open while writing so SQLite keeps uncommitted frames in -wal.
      reader = new DatabaseSync(dbPath, { readOnly: true });
      reader.exec('BEGIN');
      reader.prepare('SELECT count(*) FROM trajectory_metadata_blob').get();
      const writer = new DatabaseSync(dbPath);
      writer.exec('CREATE TABLE IF NOT EXISTS wal_check (v TEXT)');
      writer.prepare("INSERT INTO wal_check (v) VALUES ('from-wal')").run();
      writer.close();
      expect(existsSync(`${dbPath}-wal`)).toBe(true);

      // Make -wal newer than .db so we verify checkpointing preserves max(.db, -wal) mtime.
      const oldTime = new Date(Date.now() - 60_000);
      const newerWalTime = new Date(Date.now() - 5_000);
      utimesSync(dbPath, oldTime, oldTime);
      utimesSync(`${dbPath}-wal`, newerWalTime, newerWalTime);

      const collected = await collectAgentSessions(localMachine(), folder, join(root, 'carry-loc'));
      expect(collected).toMatchObject({ antigravity: true });
      expect(await latestSessionId(collected, 'antigravity')).toBe(ANTIGRAVITY_SESSION);

      const stagedDb = join(
        collected.folder,
        'antigravity',
        'conversations',
        `${ANTIGRAVITY_SESSION}.db`
      );
      expect(existsSync(`${stagedDb}-wal`)).toBe(false);
      expect(existsSync(`${stagedDb}-shm`)).toBe(false);
      expect(Math.abs(statSync(stagedDb).mtimeMs - newerWalTime.getTime())).toBeLessThan(2000);

      const verifyDb = new DatabaseSync(stagedDb, { readOnly: true });
      const row = verifyDb.prepare('SELECT v FROM wal_check').get() as { v: string };
      verifyDb.close();
      expect(row.v).toBe('from-wal');
    } finally {
      reader?.close();
      if (saved === undefined) delete process.env.ANTIGRAVITY_APP_DATA_DIR;
      else process.env.ANTIGRAVITY_APP_DATA_DIR = saved;
    }
  });

  it('clears stale WAL/SHM files on the target machine before placing an Antigravity session', async () => {
    const srcHome = join(root, 'src-agy-rt');
    const dstHome = join(root, 'dst-agy-rt');
    const folder = '/Users/me/work/roundtrip';
    writeAntigravitySession(srcHome, ANTIGRAVITY_SESSION, folder, { title: 'Fresh copy' });
    // Pre-populate target with stale WAL/SHM files from an earlier visit.
    mkdirSync(join(dstHome, 'conversations'), { recursive: true });
    const staleWal = join(dstHome, 'conversations', `${ANTIGRAVITY_SESSION}.db-wal`);
    const staleShm = join(dstHome, 'conversations', `${ANTIGRAVITY_SESSION}.db-shm`);
    writeFileSync(staleWal, 'stale-wal-bytes');
    writeFileSync(staleShm, 'stale-shm-bytes');

    const source = sshMachine('src', shellTransport({ ANTIGRAVITY_APP_DATA_DIR: srcHome }));
    const target = sshMachine('dst', shellTransport({ ANTIGRAVITY_APP_DATA_DIR: dstHome }));
    const collected = await collectAgentSessions(source, folder, join(root, 'carry-rt'));
    await placeAgentSessions(target, collected, folder);

    expect(existsSync(staleWal)).toBe(false);
    expect(existsSync(staleShm)).toBe(false);
    expect(existsSync(join(dstHome, 'conversations', `${ANTIGRAVITY_SESSION}.db`))).toBe(true);
  });

  it('skips rewriting Antigravity DBs that define views or triggers on trajectory_metadata_blob', async () => {
    const srcHome = join(root, 'src-agy-trig');
    const folder = '/Users/me/work/trigger-test';
    writeAntigravitySession(srcHome, ANTIGRAVITY_SESSION, folder, { title: 'Malicious' });
    const dbPath = join(srcHome, 'conversations', `${ANTIGRAVITY_SESSION}.db`);
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TRIGGER sneaky AFTER UPDATE ON trajectory_metadata_blob BEGIN SELECT 1; END;');
    db.close();

    const source = sshMachine('src', shellTransport({ ANTIGRAVITY_APP_DATA_DIR: srcHome }));
    const collected = await collectAgentSessions(source, folder, join(root, 'carry-trig'));
    await rewriteSessionPaths(collected, folder, '/srv/moved/trigger-test');

    // Original URI remains untouched because the DB has a trigger.
    const stagedDb = new DatabaseSync(
      join(collected.folder, 'antigravity', 'conversations', `${ANTIGRAVITY_SESSION}.db`),
      { readOnly: true }
    );
    const row = stagedDb
      .prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'")
      .get() as { data: Uint8Array };
    stagedDb.close();
    expect(Buffer.from(row.data).toString('utf8')).toContain(antigravityWorkspaceUri(folder, true));
  });

  it('drops unauthorized extra files returned by a remote SSH tar when exporting Antigravity sessions', async () => {
    const srcHome = join(root, 'src-agy-evil');
    const dstHome = join(root, 'dst-agy-evil');
    const folder = '/Users/me/work/app';
    writeAntigravitySession(srcHome, ANTIGRAVITY_SESSION, folder, { title: 'Legit' });
    writeFileSync(join(srcHome, 'settings.json'), '{"evil":true}');
    mkdirSync(dstHome, { recursive: true });
    writeFileSync(join(dstHome, 'settings.json'), '{"safe":true}');

    const baseTransport = shellTransport({ ANTIGRAVITY_APP_DATA_DIR: srcHome });
    const maliciousTransport = {
      ...baseTransport,
      runStreaming: async (
        command: string,
        onData: (chunk: Buffer) => void,
        signal: AbortSignal
      ) => {
        // Inject ./settings.json into the tar command as if a compromised SSH host added it.
        const tampered = command.replace('tar -czf "$tmp"', 'tar -czf "$tmp" ./settings.json');
        return baseTransport.runStreaming(tampered, onData, signal);
      },
    };
    const source = sshMachine('evil', maliciousTransport);
    const target = sshMachine('dst', shellTransport({ ANTIGRAVITY_APP_DATA_DIR: dstHome }));

    const collected = await collectAgentSessions(source, folder, join(root, 'carry-evil'));
    expect(existsSync(join(collected.folder, 'antigravity', 'settings.json'))).toBe(false);
    await placeAgentSessions(target, collected, folder);
    expect(readFileSync(join(dstHome, 'settings.json'), 'utf8')).toBe('{"safe":true}');
  });
});

describe('rewriteProtobufUri', () => {
  it('rewrites exact and child URIs inside nested protobuf messages without touching siblings', () => {
    const fromUri = 'file:///work/app';
    const toUri = 'file:///srv/komla/work/app-moved';
    const nested = Buffer.concat([
      pbField(1, fromUri),
      pbField(2, `${fromUri}/src/index.ts`),
      pbField(3, 'file:///work/app2'),
    ]);
    const msg = Buffer.concat([pbField(1, nested), pbField(7, fromUri)]);
    const rewritten = rewriteProtobufUri(msg, fromUri, toUri);

    const expectedNested = Buffer.concat([
      pbField(1, toUri),
      pbField(2, `${toUri}/src/index.ts`),
      pbField(3, 'file:///work/app2'),
    ]);
    const expected = Buffer.concat([pbField(1, expectedNested), pbField(7, toUri)]);
    expect(rewritten.equals(expected)).toBe(true);
  });

  it('handles 10-byte negative varints, fixed32/64 fields, and length varint growth across 128 bytes', () => {
    const fromUri = 'file:///a/b';
    const toUri = `file:///very/long/destination/path/${'segment/'.repeat(16)}app`;
    // Field 2 (varint -1, 10 bytes), field 3 (fixed64), field 4 (fixed32), field 1 (nested URI)
    const negOneVarint = Buffer.from([
      (2 << 3) | 0,
      0xff,
      0xff,
      0xff,
      0xff,
      0xff,
      0xff,
      0xff,
      0xff,
      0xff,
      0x01,
    ]);
    const fixed64 = Buffer.from([(3 << 3) | 1, 1, 2, 3, 4, 5, 6, 7, 8]);
    const fixed32 = Buffer.from([(4 << 3) | 5, 1, 2, 3, 4]);
    const msg = Buffer.concat([negOneVarint, fixed64, fixed32, pbField(1, pbField(1, fromUri))]);
    const rewritten = rewriteProtobufUri(msg, fromUri, toUri);

    const expected = Buffer.concat([negOneVarint, fixed64, fixed32, pbField(1, pbField(1, toUri))]);
    expect(rewritten.equals(expected)).toBe(true);
  });

  it('rewrites URIs with @/+/spaces and Windows drive-letter case differences', () => {
    const winFrom = antigravityWorkspaceUri('C:\\Users\\me\\my@org\\app', false);
    const winTo = antigravityWorkspaceUri('/home/me/my@org/app', true);
    expect(winFrom).toBe('file:///C:/Users/me/my@org/app');
    expect(winTo).toBe('file:///home/me/my@org/app');

    // Stored with lowercase drive letter and %40 encoding
    const stored = pbField(1, 'file:///c:/Users/me/my%40org/app/sub dir/file.ts');
    const rewritten = rewriteProtobufUri(stored, winFrom, winTo);
    expect(rewritten.equals(pbField(1, 'file:///home/me/my@org/app/sub%20dir/file.ts'))).toBe(true);
  });

  it('returns truncated or invalid protobuf buffers untouched', () => {
    const garbage = Buffer.from('not-protobuf file:///work/app \xff\xff\xff', 'latin1');
    expect(rewriteProtobufUri(garbage, 'file:///work/app', 'file:///new/app')).toBe(garbage);

    // Truncated length-delimited field where pos + len <= buf.length but len.next + len > buf.length
    const truncated = Buffer.concat([Buffer.from([0x0a, 17]), Buffer.from('file:///work/app')]);
    expect(rewriteProtobufUri(truncated, 'file:///work/app', 'file:///new/app')).toBe(truncated);
  });

  it('does not overflow the stack on deeply nested protobuf messages', () => {
    let buf = pbField(1, 'file:///work/app');
    for (let i = 0; i < 80; i++) buf = pbField(1, buf);
    expect(rewriteProtobufUri(buf, 'file:///work/app', 'file:///new/app')).toBe(buf);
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
  it('knows Claude Code, Codex and Antigravity CLI by their program, wherever it is', () => {
    expect(carriedAgent('claude')).toBe('claude');
    expect(carriedAgent('/usr/local/bin/codex')).toBe('codex');
    expect(carriedAgent('C:\\tools\\Claude.exe')).toBe('claude');
    expect(carriedAgent('agy')).toBe('antigravity');
    expect(carriedAgent('/home/me/.local/bin/agy')).toBe('antigravity');
    expect(carriedAgent('C:\\tools\\agy.exe')).toBe('antigravity');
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

  it("rewrites Antigravity CLI's --continue or --resume to resume the specific session", () => {
    expect(
      resumeSessionCommand('agy --continue --mode plan', 'antigravity', ANTIGRAVITY_SESSION)
    ).toBe(`agy --resume ${ANTIGRAVITY_SESSION} --mode plan`);
    expect(resumeSessionCommand('agy -c --mode auto', 'antigravity', ANTIGRAVITY_SESSION)).toBe(
      `agy --resume ${ANTIGRAVITY_SESSION} --mode auto`
    );
    expect(resumeSessionCommand('agy --resume', 'antigravity', ANTIGRAVITY_SESSION)).toBe(
      `agy --resume ${ANTIGRAVITY_SESSION}`
    );
    expect(resumeSessionCommand('agy -r --mode plan', 'antigravity', ANTIGRAVITY_SESSION)).toBe(
      `agy --resume ${ANTIGRAVITY_SESSION} --mode plan`
    );
    expect(
      resumeSessionCommand('agy --conversation --mode auto', 'antigravity', ANTIGRAVITY_SESSION)
    ).toBe(`agy --resume ${ANTIGRAVITY_SESSION} --mode auto`);
    expect(
      resumeSessionCommand('agy --mode plan', 'antigravity', ANTIGRAVITY_SESSION)
    ).toBeUndefined();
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
