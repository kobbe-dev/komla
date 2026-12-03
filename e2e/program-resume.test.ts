import fs from 'fs';
import path from 'path';

import {
  test as base,
  expect,
  launchApp,
  SANDBOX_DIR,
  seedDefaultProject,
  type Page,
} from './electron-app';

const test = base.extend({
  seedSandbox: async ({ cleanSandbox: _cleanSandbox }, provide) => {
    seedDefaultProject({ branchPrefix: 'resume/' });
    // Komla resumes only programs an agent preset starts. Not active, so no workspace starts the
    // real `claude` this machine may have.
    fs.writeFileSync(
      path.join(SANDBOX_DIR, 'settings', 'agent-presets.json'),
      JSON.stringify({
        presets: [
          {
            id: 'claude-agent',
            name: 'Claude Code',
            openCommand: 'claude',
            continueCommand: 'claude --continue',
          },
        ],
        activePresets: [],
      })
    );
    await provide();
  },
});

const BIN_DIR = path.join(SANDBOX_DIR, 'bin');
const LAUNCH_LOG = path.join(SANDBOX_DIR, 'agent-launches.jsonl');

/**
 * Writes a stand-in for `claude` that reports how to resume it (OSC 7577) as a real agent does:
 * signed with the terminal's OSC7577_TOKEN, naming its session. It logs each launch's arguments.
 */
function writeReportingAgent(): string {
  fs.mkdirSync(BIN_DIR, { recursive: true });
  const script = path.join(BIN_DIR, 'reporting-agent.mjs');
  fs.writeFileSync(
    script,
    `import { createHash } from 'crypto';
import fs from 'fs';
const [self, flag, session] = process.argv.slice(2);
const token = process.env.OSC7577_TOKEN;
fs.appendFileSync(${JSON.stringify(LAUNCH_LOG)}, JSON.stringify({ flag, session, token: !!token }) + '\\n');
const b64 = (text) => Buffer.from(text).toString('base64');
const argv = [self, '--resume', session].map(b64).join(',');
const body = 'pid=' + process.pid + ':time=' + Math.floor(Date.now() / 1000) + ':argv=' + argv + ':cwd=' + b64(process.cwd());
const mac = createHash('sha256').update(body + ':' + token).digest('hex');
process.stdout.write('agent session ' + session + '\\r\\n\\x1b]7577;' + body + ':mac=' + mac + '\\x1b\\\\');
setInterval(() => {}, 60_000);
`
  );
  const agent = path.join(BIN_DIR, 'claude');
  fs.writeFileSync(
    agent,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$0" "$@"\n`
  );
  fs.chmodSync(agent, 0o755);
  return agent;
}

function launches(): Array<{ flag: string; session: string; token: boolean }> {
  if (!fs.existsSync(LAUNCH_LOG)) return [];
  return fs
    .readFileSync(LAUNCH_LOG, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}

async function waitForMainUi(window: Page): Promise<void> {
  await expect(window.getByRole('button', { name: 'New Workspace' }).first()).toBeVisible({
    timeout: 15_000,
  });
}

/** The sessions the workspace's agents reported, as main keeps them. */
function reportedSessions(window: Page, workspaceId: string): Promise<string[]> {
  return window.evaluate(async (id) => {
    const workspace = (await window.api.getWorkspaces()).find((w) => w.id === id);
    return Object.values(workspace?.programResumes ?? {})
      .map((resume) => resume.argv[2])
      .sort();
  }, workspaceId);
}

test.describe('Agents that report how to resume them (OSC 7577)', () => {
  test.describe.configure({ timeout: 120_000 });
  test.skip(process.platform === 'win32', 'The stand-in agent is a POSIX shell script');

  test('come back in their own sessions, each in a tab, after Komla quits', async ({
    seedSandbox: _seedSandbox,
  }) => {
    const agent = writeReportingAgent();
    const directoryPath = path.join(SANDBOX_DIR, 'resume-me');
    fs.mkdirSync(directoryPath, { recursive: true });
    let workspaceId: string;
    {
      const { app, window } = await launchApp();
      try {
        await waitForMainUi(window);
        const created = await window.evaluate(
          (dir) =>
            window.api.createWorkspace({
              mode: 'directory',
              directoryPath: dir,
              customName: 'resume-me',
            }),
          directoryPath
        );
        workspaceId = (created as { id: string }).id;
        for (const session of ['alpha', 'beta']) {
          await window.evaluate(
            ({ id, command }) => window.api.addTerminal(id, undefined, command, 'tab'),
            { id: workspaceId, command: `'${agent}' --new ${session}` }
          );
        }
        await expect
          .poll(() => reportedSessions(window, workspaceId), { timeout: 30_000 })
          .toEqual(['alpha', 'beta']);
      } finally {
        await app.close();
      }
    }

    // Quitting kept them, where only the user can read them.
    const workspacesPath = path.join(SANDBOX_DIR, 'workspaces.json');
    expect(fs.statSync(workspacesPath).mode & 0o777).toBe(0o600);
    const saved = JSON.parse(fs.readFileSync(workspacesPath, 'utf8')) as Array<{
      id: string;
      programResumes?: Record<string, { argv: string[] }>;
    }>;
    expect(
      Object.values(saved.find((w) => w.id === workspaceId)?.programResumes ?? {})
        .map((resume) => resume.argv[2])
        .sort()
    ).toEqual(['alpha', 'beta']);
    expect(launches().every((launch) => launch.token)).toBe(true);

    {
      const { app, window } = await launchApp();
      try {
        await waitForMainUi(window);
        await window.evaluate((id) => window.api.restartWorkspace(id), workspaceId);

        await expect
          .poll(
            () =>
              launches()
                .filter((launch) => launch.flag === '--resume')
                .map((launch) => launch.session)
                .sort(),
            { timeout: 30_000 }
          )
          .toEqual(['alpha', 'beta']);
        // The resumed agents report again, from their new terminals.
        await expect
          .poll(() => reportedSessions(window, workspaceId), { timeout: 30_000 })
          .toEqual(['alpha', 'beta']);
        const terminals = await window.evaluate(
          async (id) =>
            (await window.api.getWorkspaces()).find((w) => w.id === id)?.terminals.length ?? 0,
          workspaceId
        );
        expect(terminals).toBeGreaterThanOrEqual(2);
      } finally {
        await app.close();
      }
    }
  });
});
