import fs from 'fs';
import path from 'path';

import { test as base, expect, SANDBOX_DIR, seedDefaultProject } from './electron-app';

import type { Page } from '@playwright/test';

const test = base.extend({
  seedSandbox: async ({ cleanSandbox: _cleanSandbox }, provide) => {
    seedDefaultProject({ branchPrefix: 'secret-request/' });
    await provide();
  },
});

async function readServerPort(): Promise<number> {
  const portFile = path.join(SANDBOX_DIR, 'port');
  await expect
    .poll(() => (fs.existsSync(portFile) ? Number(fs.readFileSync(portFile, 'utf8').trim()) : 0))
    .toBeGreaterThan(0);
  return Number(fs.readFileSync(portFile, 'utf8').trim());
}

/** Calls the MCP tool `komla secret ask` shares its operation with, and returns its text. */
async function requestSecret(
  port: number,
  args: Record<string, unknown>,
  signal?: AbortSignal
): Promise<{ text: string; isError: boolean }> {
  const response = await fetch(`http://127.0.0.1:${port}/api/v1/mcp`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'request_secret', arguments: args },
    }),
  });
  const data = (await response.text()).split('\n').find((line) => line.startsWith('data:'));
  const result = JSON.parse(data!.slice(5)).result as {
    content: Array<{ text: string }>;
    isError?: boolean;
  };
  return { text: result.content[0].text, isError: result.isError === true };
}

async function createWorkspace(appWindow: Page, branch: string): Promise<string> {
  await expect(appWindow.getByRole('button', { name: 'New Workspace' }).first()).toBeVisible({
    timeout: 15_000,
  });
  await appWindow.getByRole('button', { name: 'New Workspace' }).first().click();
  const dialog = appWindow.getByRole('dialog', { name: 'Create Workspace' });
  await dialog.locator('input[placeholder$="swift-fox"]').fill(branch);
  await dialog.getByRole('button', { name: /^(Launch|Create)/ }).click();
  await expect(appWindow.locator('.xterm').filter({ visible: true })).toHaveCount(1, {
    timeout: 10_000,
  });
  return appWindow.evaluate(
    async (name) =>
      (await window.api.getWorkspaces()).find((w) => w.branchName === name)!.workingDirectory,
    branch
  );
}

test.describe('komla secret ask', () => {
  test.describe.configure({ timeout: 60_000 });

  test('writes the value the user gives into the workspace, and tells the agent only that', async ({
    appWindow,
  }) => {
    const cwd = await createWorkspace(appWindow, 'secret-request/one');
    fs.writeFileSync(path.join(cwd, '.gitignore'), '.env\n');
    fs.writeFileSync(path.join(cwd, '.env'), 'NODE_ENV=development\nAPI_KEY=old\n');
    const port = await readServerPort();

    const asked = requestSecret(port, {
      cwd,
      name: 'API_KEY',
      file: '.env',
      reason: 'Run the webhook tests',
    });
    const callout = appWindow.getByRole('dialog', { name: /asks for a value/ });
    await expect(callout).toContainText('Run the webhook tests');
    await expect(callout).toContainText('Komla writes it to .env.');
    await expect(callout).not.toContainText('Git would commit');
    await appWindow.screenshot({ path: test.info().outputPath('callout.png') });

    await callout.getByLabel('API_KEY').fill('sk_test_e2e value');
    await callout.getByRole('button', { name: 'Save' }).click();

    const answer = await asked;
    expect(answer).toEqual({ text: 'Saved API_KEY to .env.', isError: false });
    expect(answer.text).not.toContain('sk_test_e2e');
    await expect(callout).toHaveCount(0);
    expect(fs.readFileSync(path.join(cwd, '.env'), 'utf8')).toBe(
      "NODE_ENV=development\nAPI_KEY='sk_test_e2e value'\n"
    );
    if (process.platform !== 'win32') {
      expect(fs.statSync(path.join(cwd, '.env')).mode & 0o777).toBe(0o600);
    }
  });

  test('asks before writing a file Git would commit, and says when the user dismisses it', async ({
    appWindow,
  }) => {
    const cwd = await createWorkspace(appWindow, 'secret-request/two');
    const port = await readServerPort();

    const declined = requestSecret(port, { cwd, name: 'API_KEY', file: 'config/dev.env' });
    const callout = appWindow.getByRole('dialog', { name: /asks for a value/ });
    await expect(callout).toContainText('Git would commit config/dev.env');
    await callout.getByRole('button', { name: 'Don’t write it' }).click();
    expect(await declined).toMatchObject({
      isError: true,
      text: expect.stringContaining('Git would commit config/dev.env'),
    });

    const dismissed = requestSecret(port, { cwd, file: 'secrets/gcp.json' });
    await callout.getByRole('button', { name: 'Dismiss' }).click();
    expect(await dismissed).toMatchObject({
      isError: true,
      text: expect.stringContaining('dismissed'),
    });
    expect(fs.existsSync(path.join(cwd, 'config/dev.env'))).toBe(false);
    expect(fs.existsSync(path.join(cwd, 'secrets/gcp.json'))).toBe(false);
  });

  test('takes the request away once the agent hangs up', async ({ appWindow }) => {
    const cwd = await createWorkspace(appWindow, 'secret-request/three');
    const port = await readServerPort();

    const agent = new AbortController();
    const asked = requestSecret(port, { cwd, name: 'API_KEY', file: '.env' }, agent.signal);
    const callout = appWindow.getByRole('dialog', { name: /asks for a value/ });
    await expect(callout).toBeVisible();
    agent.abort();
    await expect(asked).rejects.toThrow();
    await expect(callout).toBeHidden();
    await expect(appWindow.getByRole('button', { name: 'An agent asks for a value' })).toHaveCount(
      0
    );
  });
});
