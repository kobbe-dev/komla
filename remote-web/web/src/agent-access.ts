// Settings › Agents: Agent Tokens for Outside Agents (ADR 0013).
//
// A signed-in device approves a token for an agent on the user's tailnet, limited to the projects
// it picks, and sees it once to copy. The agent then calls `/remote/mcp` with it. Only the desktop
// keeps tokens, so the section shows only while this page is connected to the desktop.
//
// The list sits on Settings' main view. Adding an agent, the new token and one token's details
// each take over the sheet, so a long form or a secret never hides below the fold.

import {
  MAX_REMOTE_AGENT_TOKEN_LABEL_CHARS,
  REMOTE_AGENT_TOKEN_LIFETIME_DAYS,
  type RemoteAgentTokenSummary,
  type RemoteAppFrame,
  type RemoteProjectSummary,
} from '@komla/remote-protocol';

const DAY_MS = 24 * 60 * 60_000;
const DEFAULT_LIFETIME_DAYS = 30;
const NEVER = 'never';
const COPIED_MS = 2000;
const REVOKE_ARMED_MS = 4000;

const dayCount = (days: number) => `${days} day${days === 1 ? '' : 's'}`;
const CHEVRON =
  '<svg class="agent-token-chevron" viewBox="0 0 8 13" aria-hidden="true"><path d="M1.5 1.5 6.5 6.5 1.5 11.5" /></svg>';

export interface AgentAccessElements {
  /** Settings' main view, hidden while one of the panel's own views is open. */
  main: HTMLElement;
  section: HTMLElement;
  intro: HTMLElement;
  list: HTMLElement;
  add: HTMLButtonElement;
  form: HTMLFormElement;
  label: HTMLInputElement;
  projects: HTMLElement;
  /** Holds the lifetime radios. */
  lifetime: HTMLElement;
  /** Shown only while the token would never expire. */
  neverWarning: HTMLElement;
  /** Holds the `ssh` and `anywhere` radios. */
  where: HTMLElement;
  summary: HTMLElement;
  approve: HTMLButtonElement;
  cancel: HTMLButtonElement;
  created: HTMLElement;
  createdTitle: HTMLElement;
  token: HTMLElement;
  copyToken: HTMLButtonElement;
  mcpUrl: HTMLElement;
  copyMcpUrl: HTMLButtonElement;
  leaveWarning: HTMLElement;
  done: HTMLButtonElement;
  detail: HTMLElement;
  detailBack: HTMLButtonElement;
  detailTitle: HTMLElement;
  detailFacts: HTMLElement;
  revoke: HTMLButtonElement;
  hint: HTMLElement;
}

type AgentAccessRequest =
  | { type: 'app:agent-tokens:list' }
  | { type: 'app:agent-token:revoke'; id: string }
  | Omit<Extract<RemoteAppFrame, { type: 'app:agent-token:create' }>, 'requestId'>;

export interface AgentAccessDeps {
  /** Sends a frame with a new request id; null when the page isn't connected. */
  send(frame: AgentAccessRequest): string | null;
  projects(): RemoteProjectSummary[];
  /** The page's own origin, which serves `/remote/mcp` too. */
  origin(): string;
  copy(text: string): Promise<void>;
  now?: () => number;
}

type View = 'main' | 'form' | 'created' | 'detail';

/** A flag for a token that needs attention: one that never expires, or one that already has. */
export function agentTokenBadge(token: RemoteAgentTokenSummary, now: number): string | null {
  if (token.expiresAt === null) return 'No expiry';
  return token.expiresAt <= now ? 'Expired' : null;
}

function lastUsed(token: RemoteAgentTokenSummary): string {
  if (!token.lastUsedAt) return 'unused';
  const used = new Date(token.lastUsedAt).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
  return `used ${used}`;
}

function daysLeft(token: RemoteAgentTokenSummary, now: number): number {
  return Math.max(1, Math.ceil(((token.expiresAt ?? now) - now) / DAY_MS));
}

/** The list row's second line: time left, unless the badge already says it, and last use. */
export function agentTokenDetail(token: RemoteAgentTokenSummary, now: number): string {
  if (agentTokenBadge(token, now)) return lastUsed(token);
  return `${dayCount(daysLeft(token, now))} left · ${lastUsed(token)}`;
}

function joinNames(names: string[]): string {
  if (names.length > 3) return `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
  if (names.length <= 2) return names.join(' and ');
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

export class AgentAccessPanel {
  private tokens: RemoteAgentTokenSummary[] = [];
  private available = false;
  private view: View = 'main';
  /** The token whose details are open. */
  private detailId: string | null = null;
  /** Revoke was tapped once; the next tap revokes, for a few seconds. */
  private revokeArmed = false;
  private revokeTimer: number | undefined;
  /** The token a revoke on its way is for. */
  private revokingId: string | null = null;
  /** The new token was copied, so Done can let it go without asking. */
  private tokenCopied = false;
  private leaveArmed = false;
  /** A create or revoke on its way, which holds off another. */
  private pendingRequestId: string | null = null;
  private listRequestId: string | null = null;
  private note = '';
  private readonly copiedTimers = new Map<HTMLButtonElement, number>();
  private readonly now: () => number;

  constructor(
    private readonly els: AgentAccessElements,
    private readonly deps: AgentAccessDeps
  ) {
    this.now = deps.now ?? Date.now;
    els.label.maxLength = MAX_REMOTE_AGENT_TOKEN_LABEL_CHARS;
    els.lifetime.replaceChildren(
      ...REMOTE_AGENT_TOKEN_LIFETIME_DAYS.map((days) => {
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = 'agent-token-lifetime';
        input.value = days === null ? NEVER : String(days);
        const text = document.createElement('span');
        text.textContent = days === null ? 'Never' : dayCount(days);
        label.append(input, text);
        return label;
      })
    );
    els.add.addEventListener('click', () => this.openForm());
    els.cancel.addEventListener('click', () => this.show('main'));
    els.form.addEventListener('submit', (event) => {
      event.preventDefault();
      this.approve();
    });
    els.form.addEventListener('input', () => this.renderForm());
    els.form.addEventListener('change', () => this.renderForm());
    els.copyToken.addEventListener('click', () =>
      this.copy(els.copyToken, els.token.textContent ?? '', 'token')
    );
    els.copyMcpUrl.addEventListener('click', () =>
      this.copy(els.copyMcpUrl, els.mcpUrl.textContent ?? '', 'URL')
    );
    els.done.addEventListener('click', () => this.finishCreated());
    els.detailBack.addEventListener('click', () => this.show('main'));
    els.revoke.addEventListener('click', () => this.revoke());
  }

  /** Shown only while connected to the desktop, the one place tokens live. */
  connected(toDesktop: boolean): void {
    this.available = toDesktop;
    // A request sent before a reconnect gets no answer on the new session.
    this.pendingRequestId = null;
    // The new token stays up to be copied; the other views need the desktop.
    if (!toDesktop && this.view !== 'created') this.view = 'main';
    this.refresh();
  }

  /** Back to the main view as Settings opens, unless a new token still waits to be copied. */
  reset(): void {
    if (this.view !== 'created') this.view = 'main';
    this.note = '';
  }

  /** Asks the desktop for its tokens again, as when Settings opens: another device may have changed them. */
  refresh(): void {
    this.listRequestId = this.available
      ? this.deps.send({ type: 'app:agent-tokens:list' })
      : null;
    this.render();
  }

  /** Takes the frames meant for this section; false for any other. */
  handleFrame(frame: RemoteAppFrame): boolean {
    switch (frame.type) {
      case 'app:agent-tokens':
        if (frame.requestId === this.pendingRequestId) {
          this.pendingRequestId = null;
          // The answer to a revoke: that token's details are gone.
          if (this.view === 'detail' && this.detailId === this.revokingId) this.view = 'main';
          this.revokingId = null;
        }
        if (frame.requestId === this.listRequestId) this.listRequestId = null;
        this.tokens = frame.tokens;
        this.render();
        return true;
      case 'app:agent-token:created':
        if (frame.requestId !== this.pendingRequestId) return true;
        this.pendingRequestId = null;
        this.tokens = [frame.summary, ...this.tokens.filter(({ id }) => id !== frame.summary.id)];
        this.els.token.textContent = frame.token;
        this.els.mcpUrl.textContent = `${this.deps.origin()}/remote/mcp`;
        this.els.createdTitle.textContent = `${frame.summary.label} is ready`;
        this.tokenCopied = false;
        this.leaveArmed = false;
        this.show('created');
        return true;
      case 'app:error':
        if (!frame.requestId) return false;
        if (frame.requestId === this.listRequestId) this.listRequestId = null;
        else if (frame.requestId === this.pendingRequestId) this.pendingRequestId = null;
        else return false;
        this.note = frame.message;
        this.revokeArmed = false;
        this.render();
        return true;
      default:
        return false;
    }
  }

  private show(view: View): void {
    this.view = view;
    this.note = '';
    this.revokeArmed = false;
    this.render();
  }

  private request(frame: AgentAccessRequest): void {
    this.note = '';
    this.pendingRequestId = this.deps.send(frame);
    if (!this.pendingRequestId) this.note = 'Not connected.';
  }

  private checked(container: HTMLElement): HTMLInputElement | null {
    return container.querySelector<HTMLInputElement>('input:checked');
  }

  private select(container: HTMLElement, value: string): void {
    for (const input of container.querySelectorAll<HTMLInputElement>('input')) {
      input.checked = input.value === value;
    }
  }

  private openForm(): void {
    this.els.label.value = '';
    // Each new token starts at the stricter choices.
    this.select(this.els.where, 'ssh');
    this.select(this.els.lifetime, String(DEFAULT_LIFETIME_DAYS));
    const projects = this.deps.projects();
    this.els.projects.replaceChildren(
      this.els.projects.querySelector('legend') ?? '',
      ...projects.map((project) => {
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.value = project.id;
        // One project is the obvious choice when it's the only one.
        input.checked = projects.length === 1;
        const name = document.createElement('span');
        name.textContent = project.name;
        label.append(input, name);
        return label;
      })
    );
    this.show('form');
    this.els.label.focus();
  }

  private selectedProjectIds(): string[] {
    return [...this.els.projects.querySelectorAll<HTMLInputElement>('input:checked')].map(
      (input) => input.value
    );
  }

  private lifetimeDays(): 7 | 30 | 90 | null {
    const value = this.checked(this.els.lifetime)?.value ?? String(DEFAULT_LIFETIME_DAYS);
    return value === NEVER ? null : (Number(value) as 7 | 30 | 90);
  }

  private sshOnly(): boolean {
    return this.checked(this.els.where)?.value !== 'anywhere';
  }

  private approve(): void {
    const label = this.els.label.value.trim();
    const projectIds = this.selectedProjectIds();
    if (!label || projectIds.length === 0) return;
    this.request({
      type: 'app:agent-token:create',
      label,
      projectIds,
      lifetimeDays: this.lifetimeDays(),
      sshOnly: this.sshOnly(),
    });
    this.render();
  }

  private openDetail(token: RemoteAgentTokenSummary): void {
    this.detailId = token.id;
    this.show('detail');
  }

  private revoke(): void {
    const token = this.tokens.find(({ id }) => id === this.detailId);
    if (!token) return;
    if (!this.revokeArmed) {
      this.revokeArmed = true;
      window.clearTimeout(this.revokeTimer);
      this.revokeTimer = window.setTimeout(() => {
        this.revokeArmed = false;
        this.render();
      }, REVOKE_ARMED_MS);
      this.render();
      return;
    }
    this.revokeArmed = false;
    window.clearTimeout(this.revokeTimer);
    this.revokingId = token.id;
    this.request({ type: 'app:agent-token:revoke', id: token.id });
    this.render();
  }

  private finishCreated(): void {
    if (!this.tokenCopied && !this.leaveArmed) {
      this.leaveArmed = true;
      this.render();
      return;
    }
    // The token leaves the page once the user is done with it.
    this.els.token.textContent = '';
    this.show('main');
  }

  private copy(button: HTMLButtonElement, text: string, what: 'token' | 'URL'): void {
    if (!text) return;
    this.deps.copy(text).then(
      () => {
        if (what === 'token') {
          this.tokenCopied = true;
          this.leaveArmed = false;
        }
        this.note = '';
        window.clearTimeout(this.copiedTimers.get(button));
        const label = button.dataset.label ?? button.getAttribute('aria-label') ?? '';
        button.dataset.label = label;
        button.classList.add('copied');
        // Screen readers hear it too: the button's name says it worked.
        button.setAttribute('aria-label', what === 'token' ? 'Token copied' : 'MCP URL copied');
        this.copiedTimers.set(
          button,
          window.setTimeout(() => {
            button.classList.remove('copied');
            button.setAttribute('aria-label', label);
          }, COPIED_MS)
        );
        this.render();
      },
      () => {
        this.note = `Couldn't copy. Select the ${what} instead.`;
        this.render();
      }
    );
  }

  private projectNames(token: Pick<RemoteAgentTokenSummary, 'projectIds'>): string[] {
    const projects = new Map(this.deps.projects().map((project) => [project.id, project.name]));
    return token.projectIds.map((id) => projects.get(id) ?? 'Removed project');
  }

  private renderForm(): void {
    const days = this.lifetimeDays();
    const projectIds = this.selectedProjectIds();
    this.els.neverWarning.hidden = days !== null;
    this.els.approve.disabled =
      this.pendingRequestId !== null || !this.els.label.value.trim() || projectIds.length === 0;
    // One sentence says what the token will allow, so the user approves the grant, not the fields.
    this.els.summary.hidden = projectIds.length === 0;
    if (projectIds.length === 0) return;
    const strong = (text: string) => {
      const b = document.createElement('b');
      b.textContent = text;
      return b;
    };
    const names = this.projectNames({ projectIds });
    this.els.summary.replaceChildren(
      strong(this.els.label.value.trim() || 'This agent'),
      ' can start workspaces in ',
      strong(joinNames(names)),
      this.sshOnly() ? ', on SSH hosts, ' : ', on SSH hosts and this computer, ',
      strong(days === null ? 'until you revoke it' : `for ${dayCount(days)}`),
      '.'
    );
  }

  private renderList(now: number): void {
    this.els.list.replaceChildren(
      ...this.tokens.map((token) => {
        const item = document.createElement('li');
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'agent-token-row';
        const text = document.createElement('span');
        text.className = 'settings-text';
        const name = document.createElement('strong');
        name.textContent = token.label;
        const detail = document.createElement('small');
        const badge = agentTokenBadge(token, now);
        if (badge) {
          const flag = document.createElement('span');
          flag.className = `agent-token-badge${badge === 'Expired' ? ' expired' : ''}`;
          flag.textContent = badge;
          detail.append(flag, ' ');
        }
        detail.append(agentTokenDetail(token, now));
        text.append(name, detail);
        row.append(text);
        row.insertAdjacentHTML('beforeend', CHEVRON);
        row.addEventListener('click', () => this.openDetail(token));
        item.append(row);
        return item;
      })
    );
    this.els.list.hidden = this.tokens.length === 0;
    this.els.intro.hidden = this.tokens.length > 0;
  }

  private renderDetail(now: number): void {
    const token = this.tokens.find(({ id }) => id === this.detailId);
    if (!token) {
      if (this.view === 'detail') this.view = 'main';
      return;
    }
    this.els.detailTitle.textContent = token.label;
    const expires =
      token.expiresAt === null
        ? 'Never'
        : token.expiresAt <= now
          ? 'Expired'
          : `${new Date(token.expiresAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · in ${dayCount(daysLeft(token, now))}`;
    const used = lastUsed(token);
    const facts: [string, string][] = [
      ['Projects', this.projectNames(token).join(', ')],
      ['Runs on', token.sshOnly ? 'SSH hosts' : 'SSH + this computer'],
      ['Expires', expires],
      ['Last used', used === 'unused' ? 'Never' : used.replace(/^used /, '')],
    ];
    this.els.detailFacts.replaceChildren(
      ...facts.map(([term, value]) => {
        const row = document.createElement('div');
        const dt = document.createElement('dt');
        dt.textContent = term;
        const dd = document.createElement('dd');
        dd.textContent = value;
        row.append(dt, dd);
        return row;
      })
    );
    this.els.revoke.textContent = this.revokeArmed ? 'Tap again to revoke' : 'Revoke';
    this.els.revoke.disabled = this.pendingRequestId !== null;
  }

  render(): void {
    const now = this.now();
    this.els.section.hidden = !this.available;
    this.renderList(now);
    this.renderDetail(now);
    this.renderForm();
    const noProjects = this.deps.projects().length === 0;
    this.els.add.hidden = noProjects;

    const view = this.view;
    this.els.main.hidden = view !== 'main';
    this.els.form.hidden = view !== 'form';
    this.els.created.hidden = view !== 'created';
    this.els.detail.hidden = view !== 'detail';

    this.els.leaveWarning.hidden = !this.leaveArmed;
    this.els.done.textContent = this.leaveArmed ? 'Leave anyway' : 'Done';
    this.els.done.classList.toggle('primary', this.tokenCopied);

    // One note, shown in whichever view is open, just above its action.
    const hint =
      this.note || (view === 'main' && noProjects ? 'Add a project in Komla first.' : '');
    this.els.hint.textContent = hint;
    this.els.hint.hidden = !hint;
    const anchor =
      view === 'form'
        ? this.els.approve
        : view === 'created'
          ? this.els.done
          : view === 'detail'
            ? this.els.revoke
            : null;
    if (anchor) anchor.before(this.els.hint);
    else this.els.add.after(this.els.hint);
  }
}

/** Finds the panel's elements in Settings' markup. */
export function agentAccessElements(byId: (id: string) => HTMLElement): AgentAccessElements {
  return {
    main: byId('settings-main'),
    section: byId('agent-access'),
    intro: byId('agent-access-intro'),
    list: byId('agent-token-list'),
    add: byId('agent-token-add') as HTMLButtonElement,
    form: byId('agent-token-form') as HTMLFormElement,
    label: byId('agent-token-label') as HTMLInputElement,
    projects: byId('agent-token-projects'),
    lifetime: byId('agent-token-lifetime-options'),
    neverWarning: byId('agent-token-never-warning'),
    where: byId('agent-token-where'),
    summary: byId('agent-token-summary'),
    approve: byId('agent-token-approve') as HTMLButtonElement,
    cancel: byId('agent-token-cancel') as HTMLButtonElement,
    created: byId('agent-token-created'),
    createdTitle: byId('agent-token-created-title'),
    token: byId('agent-token-value'),
    copyToken: byId('agent-token-copy') as HTMLButtonElement,
    mcpUrl: byId('agent-mcp-url'),
    copyMcpUrl: byId('agent-mcp-url-copy') as HTMLButtonElement,
    leaveWarning: byId('agent-token-leave-warning'),
    done: byId('agent-token-done') as HTMLButtonElement,
    detail: byId('agent-token-detail'),
    detailBack: byId('agent-token-detail-back') as HTMLButtonElement,
    detailTitle: byId('agent-token-detail-title'),
    detailFacts: byId('agent-token-detail-facts'),
    revoke: byId('agent-token-revoke') as HTMLButtonElement,
    hint: byId('agent-token-hint'),
  };
}
