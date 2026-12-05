// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AgentAccessPanel,
  agentAccessElements,
  agentTokenBadge,
  agentTokenDetail,
  type AgentAccessDeps,
} from '../agent-access';

import type { RemoteAgentTokenSummary } from '@komla/remote-protocol';

const html = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'index.html'),
  'utf8'
);
const DAY_MS = 24 * 60 * 60_000;
const NOW = 1_700_000_000_000;
const TOKEN = `komla_agent_${'A'.repeat(43)}`;

const summary: RemoteAgentTokenSummary = {
  id: 'tok-1',
  label: 'Grok bot',
  projectIds: ['web'],
  sshOnly: true,
  createdAt: NOW,
  expiresAt: NOW + 30 * DAY_MS,
};

function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function setup(projects = [{ id: 'web', name: 'Web', repositoryPath: '/r/web' }]) {
  document.body.innerHTML = html.slice(html.indexOf('<body'), html.indexOf('</body>'));
  const sent: unknown[] = [];
  let next = 0;
  const deps: AgentAccessDeps = {
    send: vi.fn((frame) => {
      sent.push(frame);
      return `r${++next}`;
    }),
    projects: () => projects,
    origin: () => 'https://box.tail1.ts.net',
    copy: vi.fn(async () => {}),
    now: () => NOW,
  };
  const panel = new AgentAccessPanel(agentAccessElements(byId), deps);
  return { panel, sent, deps };
}

function fillForm(label: string, projectId?: string) {
  byId<HTMLInputElement>('agent-token-label').value = label;
  if (projectId) {
    byId('agent-token-projects').querySelector<HTMLInputElement>(
      `input[value="${projectId}"]`
    )!.checked = true;
  }
  byId('agent-token-form').dispatchEvent(new Event('input'));
}

function choose(name: string, value: string) {
  document.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`)!.checked =
    true;
  byId('agent-token-form').dispatchEvent(new Event('change'));
}

function submit() {
  byId('agent-token-form').dispatchEvent(new Event('submit', { cancelable: true }));
}

function tokenRow(): HTMLButtonElement {
  return byId('agent-token-list').querySelector<HTMLButtonElement>('.agent-token-row')!;
}

describe('Agent access', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('shows only while connected to the desktop, which it asks for its tokens', () => {
    const { panel, sent } = setup();

    panel.connected(false);
    expect(byId('agent-access').hidden).toBe(true);
    expect(sent).toEqual([]);

    panel.connected(true);
    expect(byId('agent-access').hidden).toBe(false);
    expect(byId('agent-access-intro').hidden).toBe(false);
    expect(sent).toEqual([{ type: 'app:agent-tokens:list' }]);
  });

  it('creates a token in its own view, says what it allows, and shows it once with the address to call', async () => {
    const { panel, sent, deps } = setup([
      { id: 'web', name: 'Web', repositoryPath: '/r/web' },
      { id: 'api', name: 'API', repositoryPath: '/r/api' },
    ]);
    panel.connected(true);

    byId<HTMLButtonElement>('agent-token-add').click();
    expect(byId('settings-main').hidden).toBe(true);
    expect(byId('agent-token-form').hidden).toBe(false);
    const approve = byId<HTMLButtonElement>('agent-token-approve');
    expect(approve.disabled).toBe(true);
    fillForm('Grok bot', 'api');
    expect(approve.disabled).toBe(false);
    choose('agent-token-lifetime', '7');
    expect(byId('agent-token-summary').textContent).toBe(
      'Grok bot can start workspaces in API, on SSH hosts, for 7 days.'
    );
    submit();

    expect(sent.at(-1)).toEqual({
      type: 'app:agent-token:create',
      label: 'Grok bot',
      projectIds: ['api'],
      lifetimeDays: 7,
      // The stricter choice unless the user picks otherwise.
      sshOnly: true,
    });

    panel.handleFrame({
      type: 'app:agent-token:created',
      requestId: 'r2',
      token: TOKEN,
      summary: { ...summary, projectIds: ['api'] },
    });
    expect(byId('agent-token-form').hidden).toBe(true);
    expect(byId('agent-token-created').hidden).toBe(false);
    expect(byId('agent-token-created-title').textContent).toBe('Grok bot is ready');
    expect(byId('agent-token-value').textContent).toBe(TOKEN);
    expect(byId('agent-mcp-url').textContent).toBe('https://box.tail1.ts.net/remote/mcp');

    byId<HTMLButtonElement>('agent-token-copy').click();
    expect(deps.copy).toHaveBeenCalledWith(TOKEN);
    await Promise.resolve();
    expect(byId('agent-token-copy').classList.contains('copied')).toBe(true);
    expect(byId('agent-token-copy').getAttribute('aria-label')).toBe('Token copied');

    byId<HTMLButtonElement>('agent-token-done').click();
    expect(byId('agent-token-value').textContent).toBe('');
    expect(byId('agent-token-created').hidden).toBe(true);
    expect(byId('settings-main').hidden).toBe(false);
    expect(byId('agent-token-list').textContent).toContain('30 days left · unused');
    expect(byId('agent-access-intro').hidden).toBe(true);
  });

  it('asks before letting go of a token that was never copied', () => {
    const { panel } = setup();
    panel.connected(true);
    byId<HTMLButtonElement>('agent-token-add').click();
    fillForm('Grok bot');
    submit();
    panel.handleFrame({
      type: 'app:agent-token:created',
      requestId: 'r2',
      token: TOKEN,
      summary,
    });

    const done = byId<HTMLButtonElement>('agent-token-done');
    done.click();
    expect(byId('agent-token-leave-warning').hidden).toBe(false);
    expect(byId('agent-token-value').textContent).toBe(TOKEN);
    expect(done.textContent).toBe('Leave anyway');

    // Reopening Settings keeps the token up, since it was never copied.
    panel.reset();
    panel.render();
    expect(byId('agent-token-created').hidden).toBe(false);

    done.click();
    expect(byId('agent-token-created').hidden).toBe(true);
    expect(byId('agent-token-value').textContent).toBe('');
  });

  it('lets go of a request a reconnect left unanswered, and asks for the list again', () => {
    const { panel, sent } = setup();
    panel.connected(true);
    panel.handleFrame({
      type: 'app:agent-tokens',
      requestId: 'r1',
      tokens: [summary],
    });
    tokenRow().click();
    const revoke = byId<HTMLButtonElement>('agent-token-revoke');
    revoke.click();
    revoke.click();
    expect(revoke.disabled).toBe(true);

    panel.connected(true);

    expect(sent.at(-1)).toEqual({ type: 'app:agent-tokens:list' });
    expect(revoke.disabled).toBe(false);
  });

  it('asks for the list again when Settings opens, as another device may have changed it', () => {
    const { panel, sent } = setup();
    panel.connected(true);

    panel.refresh();

    expect(sent).toEqual([{ type: 'app:agent-tokens:list' }, { type: 'app:agent-tokens:list' }]);
  });

  it('opens Settings on its main view again, leaving a half-filled form behind', () => {
    const { panel } = setup();
    panel.connected(true);
    byId<HTMLButtonElement>('agent-token-add').click();

    panel.reset();
    panel.refresh();

    expect(byId('settings-main').hidden).toBe(false);
    expect(byId('agent-token-form').hidden).toBe(true);
  });

  it('lets this computer in only when the user picks it, and starts each new token at SSH only', () => {
    const { panel, sent } = setup();
    panel.connected(true);
    byId<HTMLButtonElement>('agent-token-add').click();
    fillForm('Laptop bot');
    choose('agent-token-where', 'anywhere');
    expect(byId('agent-token-summary').textContent).toContain('on SSH hosts and this computer');
    submit();

    expect(sent.at(-1)).toMatchObject({
      type: 'app:agent-token:create',
      sshOnly: false,
    });

    byId<HTMLButtonElement>('agent-token-cancel').click();
    expect(byId('settings-main').hidden).toBe(false);
    byId<HTMLButtonElement>('agent-token-add').click();
    expect(
      document.querySelector<HTMLInputElement>('input[name="agent-token-where"]:checked')!.value
    ).toBe('ssh');
  });

  it('warns only while the token would never expire, and asks for one that works until revoked', () => {
    const { panel, sent } = setup();
    panel.connected(true);
    byId<HTMLButtonElement>('agent-token-add').click();
    const warning = byId('agent-token-never-warning');
    expect(warning.hidden).toBe(true);

    fillForm('Grok bot');
    choose('agent-token-lifetime', 'never');
    expect(warning.hidden).toBe(false);
    expect(byId('agent-token-summary').textContent).toContain('until you revoke it');
    submit();
    expect(sent.at(-1)).toMatchObject({
      type: 'app:agent-token:create',
      lifetimeDays: null,
    });

    // The next token starts at 30 days again, without the warning.
    byId<HTMLButtonElement>('agent-token-cancel').click();
    byId<HTMLButtonElement>('agent-token-add').click();
    expect(
      document.querySelector<HTMLInputElement>('input[name="agent-token-lifetime"]:checked')!.value
    ).toBe('30');
    expect(warning.hidden).toBe(true);
  });

  it('revokes a token from its details, on a second tap', () => {
    const { panel, sent } = setup();
    panel.connected(true);
    panel.handleFrame({
      type: 'app:agent-tokens',
      requestId: 'r1',
      tokens: [summary],
    });

    tokenRow().click();
    expect(byId('agent-token-detail').hidden).toBe(false);
    expect(byId('agent-token-detail-title').textContent).toBe('Grok bot');
    expect(byId('agent-token-detail-facts').textContent).toContain('Web');
    const revoke = byId<HTMLButtonElement>('agent-token-revoke');
    revoke.click();
    expect(sent.at(-1)).toEqual({ type: 'app:agent-tokens:list' });
    expect(revoke.textContent).toBe('Tap again to revoke');
    revoke.click();
    expect(sent.at(-1)).toEqual({
      type: 'app:agent-token:revoke',
      id: 'tok-1',
    });

    panel.handleFrame({
      type: 'app:agent-tokens',
      requestId: 'r2',
      tokens: [],
    });
    expect(byId('agent-token-detail').hidden).toBe(true);
    expect(byId('settings-main').hidden).toBe(false);
  });

  it('lets an unconfirmed revoke lapse after a few seconds', () => {
    vi.useFakeTimers();
    try {
      const { panel, sent } = setup();
      panel.connected(true);
      panel.handleFrame({ type: 'app:agent-tokens', requestId: 'r1', tokens: [summary] });
      tokenRow().click();
      const revoke = byId<HTMLButtonElement>('agent-token-revoke');
      revoke.click();
      vi.advanceTimersByTime(5000);
      expect(revoke.textContent).toBe('Revoke');
      revoke.click();
      expect(sent.at(-1)).toEqual({ type: 'app:agent-tokens:list' });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps another token's details open when an earlier revoke is answered", () => {
    const { panel } = setup();
    const other = { ...summary, id: 'tok-2', label: 'Codex' };
    panel.connected(true);
    panel.handleFrame({ type: 'app:agent-tokens', requestId: 'r1', tokens: [summary, other] });
    tokenRow().click();
    byId<HTMLButtonElement>('agent-token-revoke').click();
    byId<HTMLButtonElement>('agent-token-revoke').click();
    byId<HTMLButtonElement>('agent-token-detail-back').click();
    byId('agent-token-list').querySelectorAll<HTMLButtonElement>('.agent-token-row')[1]!.click();
    expect(byId('agent-token-detail-title').textContent).toBe('Codex');

    panel.handleFrame({ type: 'app:agent-tokens', requestId: 'r2', tokens: [other] });
    expect(byId('agent-token-detail').hidden).toBe(false);
    expect(byId('agent-token-detail-title').textContent).toBe('Codex');
  });

  it("shows the desktop's refusal of its own request in the open view, and leaves other errors alone", () => {
    const { panel } = setup();
    panel.connected(true);
    byId<HTMLButtonElement>('agent-token-add').click();
    fillForm('Grok bot');
    submit();

    expect(
      panel.handleFrame({
        type: 'app:error',
        requestId: 'other',
        code: 'x',
        message: 'Nope',
      })
    ).toBe(false);
    expect(
      panel.handleFrame({
        type: 'app:error',
        requestId: 'r2',
        code: 'agent-token-rejected',
        message: 'Komla keeps at most 32 agent tokens. Revoke one first.',
      })
    ).toBe(true);
    const hint = byId('agent-token-hint');
    expect(hint.textContent).toBe('Komla keeps at most 32 agent tokens. Revoke one first.');
    expect(byId('agent-token-form').contains(hint)).toBe(true);
  });

  it('asks for a project first when there is none', () => {
    const { panel } = setup([]);
    panel.connected(true);

    expect(byId('agent-token-add').hidden).toBe(true);
    expect(byId('agent-token-hint').textContent).toBe('Add a project in Komla first.');
  });

  it('flags tokens that never expire or already have, and says when one was last used', () => {
    expect(agentTokenDetail({ ...summary, expiresAt: NOW + 1 }, NOW)).toBe('1 day left · unused');
    expect(agentTokenBadge({ ...summary, expiresAt: NOW }, NOW)).toBe('Expired');
    expect(agentTokenDetail({ ...summary, expiresAt: NOW }, NOW)).toBe('unused');
    expect(agentTokenBadge({ ...summary, expiresAt: null }, NOW)).toBe('No expiry');
    expect(agentTokenBadge(summary, NOW)).toBeNull();
    expect(agentTokenDetail({ ...summary, lastUsedAt: NOW }, NOW)).toMatch(/^30 days left · used /);
  });
});
