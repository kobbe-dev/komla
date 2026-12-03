/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getAllLeaves } from '../../../src/renderer/lib/layout-utils';
import { openTerminalUrl } from '../../../src/renderer/lib/open-terminal-url';
import { useDevPreviewOffersStore } from '../../../src/renderer/stores/dev-preview-offers.store';
import { useLayoutStore } from '../../../src/renderer/stores/layout.store';
import { usePaneSurfacesStore } from '../../../src/renderer/stores/pane-surfaces.store';
import { useSshHostsStore } from '../../../src/renderer/stores/ssh-hosts.store';
import { useToastStore } from '../../../src/renderer/stores/toast.store';
import { useWorkspacesStore } from '../../../src/renderer/stores/workspaces.store';

import type { SshHost, SshLinkForward, Workspace } from '../../../src/shared/types';

const openExternal = vi.fn();
const startSshLinkForward = vi.fn();
const stopSshLinkForward = vi.fn();
const findLocalPortHolder = vi.fn();
const updateWorkspace = vi.fn();

function forwardTo(localPort: number, remotePort: number, started = false): SshLinkForward {
  return {
    id: 'forward-1',
    workspaceId: 'ssh-ws',
    localUrl: `http://127.0.0.1:${localPort}`,
    localPort,
    remotePort,
    started,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  openExternal.mockResolvedValue(undefined);
  stopSshLinkForward.mockResolvedValue(undefined);
  findLocalPortHolder.mockResolvedValue(null);
  updateWorkspace.mockResolvedValue(undefined);
  useToastStore.setState({ toasts: [] });
  useSshHostsStore.setState({
    hosts: [
      { id: 'devbox', name: 'Devbox' },
      { id: 'otherbox', name: 'Otherbox' },
    ] as SshHost[],
  });
  useWorkspacesStore.setState({
    workspaces: [
      { id: 'ssh-ws', backend: { kind: 'ssh', hostId: 'devbox' } },
      { id: 'local-ws', backend: { kind: 'local' } },
    ] as unknown as Workspace[],
  });
  (window as unknown as { api: unknown }).api = {
    openExternal,
    startSshLinkForward,
    stopSshLinkForward,
    findLocalPortHolder,
    updateWorkspace,
  };
});

describe('openTerminalUrl in the default browser', () => {
  it('opens a localhost link from an SSH host through a tunnel, at the same host name', async () => {
    startSshLinkForward.mockResolvedValue(forwardTo(5173, 5173));

    openTerminalUrl('http://localhost:5173/app?tab=2#top', 'external', { workspaceId: 'ssh-ws' });

    await vi.waitFor(() =>
      expect(openExternal).toHaveBeenCalledWith('http://localhost:5173/app?tab=2#top')
    );
    expect(startSshLinkForward).toHaveBeenCalledWith('ssh-ws', 5173, 'http');
    // A forward the host already had serves it, so there's nothing new to stop.
    expect(useToastStore.getState().toasts).toEqual([]);
    expect(findLocalPortHolder).not.toHaveBeenCalled();
  });

  it('says what holds the port when the page opens at another one, which a site may refuse', async () => {
    startSshLinkForward.mockResolvedValue(forwardTo(54321, 3000, true));
    findLocalPortHolder.mockResolvedValue({ kind: 'program', name: 'node' });

    openTerminalUrl('http://localhost:3000', 'external', { workspaceId: 'ssh-ws' });

    await vi.waitFor(() =>
      expect(useToastStore.getState().toasts).toMatchObject([
        {
          type: 'info',
          message:
            'Port 3000 on Devbox is forwarded to localhost:54321, as node uses port 3000 on this computer. A site that checks its address may refuse to load there.',
          dismissOnTimeout: false,
          action: { label: 'Stop' },
        },
      ])
    );
    expect(openExternal).toHaveBeenCalledWith('http://localhost:54321/');
    expect(findLocalPortHolder).toHaveBeenCalledWith(3000);
  });

  it.each([
    [
      { kind: 'forward', hostId: 'otherbox', remotePort: 3000 },
      "Komla's forward of port 3000 on Otherbox uses port 3000",
    ],
    [null, "port 3000 isn't free"],
  ])('names a holder %j', async (holder, phrase) => {
    startSshLinkForward.mockResolvedValue(forwardTo(54321, 3000, true));
    findLocalPortHolder.mockResolvedValue(holder);

    openTerminalUrl('http://localhost:3000', 'external', { workspaceId: 'ssh-ws' });

    await vi.waitFor(() =>
      expect(useToastStore.getState().toasts[0]?.message).toContain(`, as ${phrase} on this`)
    );
  });

  it('says a holder it cannot find without blaming a program', async () => {
    startSshLinkForward.mockResolvedValue(forwardTo(54321, 80, true));
    findLocalPortHolder.mockRejectedValue(new Error('gone'));

    openTerminalUrl('http://localhost', 'external', { workspaceId: 'ssh-ws' });

    await vi.waitFor(() =>
      expect(useToastStore.getState().toasts[0]?.message).toBe(
        "Port 80 on Devbox is forwarded to localhost:54321, as port 80 isn't free on this computer. A site that checks its address may refuse to load there."
      )
    );
  });

  it('reminds why a forward the host already had opens the page at another port, once', async () => {
    startSshLinkForward.mockResolvedValue(forwardTo(5174, 5173));

    openTerminalUrl('http://localhost:5173', 'external', { workspaceId: 'ssh-ws' });
    openTerminalUrl('http://localhost:5173', 'external', { workspaceId: 'ssh-ws' });

    await vi.waitFor(() => expect(openExternal).toHaveBeenCalledTimes(2));
    await vi.waitFor(() =>
      expect(useToastStore.getState().toasts).toMatchObject([
        {
          message:
            "Port 5173 on Devbox is forwarded to localhost:5174, as port 5173 wasn't free on this computer when the forward started. A site that checks its address may refuse to load there.",
          dismissOnTimeout: true,
        },
      ])
    );
    expect(openExternal).toHaveBeenCalledWith('http://localhost:5174/');
    // What held the port then may be gone now, so it isn't looked up again.
    expect(findLocalPortHolder).not.toHaveBeenCalled();
    // It isn't this link's forward to stop.
    expect(useToastStore.getState().toasts[0]?.action).toBeUndefined();
  });

  it('stops showing progress once the page opens, while it finds what holds the port', async () => {
    let finishForward: (forward: SshLinkForward) => void = () => {};
    startSshLinkForward.mockReturnValue(
      new Promise<SshLinkForward>((resolve) => (finishForward = resolve))
    );
    findLocalPortHolder.mockReturnValue(new Promise(() => {}));

    openTerminalUrl('http://localhost:3000', 'external', { workspaceId: 'ssh-ws' });

    await vi.waitFor(() =>
      expect(useToastStore.getState().toasts).toMatchObject([{ progress: true }])
    );
    finishForward(forwardTo(54321, 3000, true));
    await vi.waitFor(() => expect(findLocalPortHolder).toHaveBeenCalled());
    expect(useToastStore.getState().toasts).toEqual([]);
  });

  it('says when it forwards a port, with a way to stop it', async () => {
    startSshLinkForward.mockResolvedValue(forwardTo(3000, 3000, true));

    openTerminalUrl('http://localhost:3000', 'external', { workspaceId: 'ssh-ws' });

    await vi.waitFor(() =>
      expect(useToastStore.getState().toasts).toMatchObject([
        {
          type: 'info',
          message: 'Port 3000 on Devbox is forwarded to localhost:3000',
          action: { label: 'Stop' },
        },
      ])
    );
    expect(openExternal).toHaveBeenCalledWith('http://localhost:3000/');
    useToastStore.getState().toasts[0]!.action!.onClick();
    expect(stopSshLinkForward).toHaveBeenCalledWith('ssh-ws', 'forward-1');
  });

  it('shows progress while the tunnel takes a while to start', async () => {
    let finishForward: (forward: SshLinkForward) => void = () => {};
    startSshLinkForward.mockReturnValue(
      new Promise<SshLinkForward>((resolve) => (finishForward = resolve))
    );

    openTerminalUrl('https://127.0.0.1:8443', 'external', { workspaceId: 'ssh-ws' });

    await vi.waitFor(() =>
      expect(useToastStore.getState().toasts).toMatchObject([
        { message: 'Forwarding port 8443 from the SSH host…', progress: true },
      ])
    );
    finishForward(forwardTo(8443, 8443));
    await vi.waitFor(() => expect(openExternal).toHaveBeenCalledWith('https://127.0.0.1:8443/'));
    expect(useToastStore.getState().toasts).toEqual([]);
  });

  it('says why when the tunnel fails, and opens nothing', async () => {
    startSshLinkForward.mockRejectedValue(
      new Error(
        "Error invoking remote method 'workspace:start-ssh-link-forward': Error: Remote port 3000 on this SSH host is already forwarded by another workspace."
      )
    );

    openTerminalUrl('http://0.0.0.0:3000', 'external', { workspaceId: 'ssh-ws' });

    await vi.waitFor(() =>
      expect(useToastStore.getState().toasts).toMatchObject([
        {
          type: 'error',
          message:
            "Couldn't open http://localhost:3000/: Remote port 3000 on this SSH host is already forwarded by another workspace.",
        },
      ])
    );
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('opens other links from an SSH host, and links from this computer, as they are', () => {
    openTerminalUrl('https://example.com/docs', 'external', { workspaceId: 'ssh-ws' });
    openTerminalUrl('http://localhost:5173', 'external', {
      workspaceId: 'ssh-ws',
      executionLocation: 'local-copy',
    });
    openTerminalUrl('http://localhost:3000', 'external', { workspaceId: 'local-ws' });
    openTerminalUrl('http://localhost:4000', 'external', {});

    expect(openExternal.mock.calls).toEqual([
      ['https://example.com/docs'],
      ['http://localhost:5173'],
      ['http://localhost:3000'],
      ['http://localhost:4000'],
    ]);
    expect(startSshLinkForward).not.toHaveBeenCalled();
  });

  it("stops the tunnel it started when the default browser can't open the page", async () => {
    startSshLinkForward.mockResolvedValue(forwardTo(3000, 3000, true));
    openExternal.mockRejectedValue(new Error('No default browser'));

    openTerminalUrl('http://localhost:3000', 'external', { workspaceId: 'ssh-ws' });

    await vi.waitFor(() => expect(stopSshLinkForward).toHaveBeenCalledWith('ssh-ws', 'forward-1'));
    expect(useToastStore.getState().toasts).toMatchObject([
      { type: 'error', message: "Couldn't open http://localhost:3000: No default browser" },
    ]);
  });

  it('says why when the default browser cannot open a link', async () => {
    openExternal.mockRejectedValue(new Error('No application is registered for this link'));

    openTerminalUrl('vscode://file/tmp/a.ts', 'external', { workspaceId: 'ssh-ws' });

    await vi.waitFor(() =>
      expect(useToastStore.getState().toasts).toMatchObject([
        {
          type: 'error',
          message:
            "Couldn't open vscode://file/tmp/a.ts: No application is registered for this link",
        },
      ])
    );
  });
});

describe('openTerminalUrl and recent links', () => {
  it("adds a link to another site to the workspace's recent links, wherever it opens", () => {
    openTerminalUrl('https://github.com/acme/app/pull/3', 'external', { workspaceId: 'local-ws' });

    const workspace = useWorkspacesStore.getState().workspaces.find((w) => w.id === 'local-ws');
    expect(workspace?.recentLinks).toEqual([
      { url: 'https://github.com/acme/app/pull/3', openedAt: expect.any(Number) },
    ]);
    expect(updateWorkspace).toHaveBeenCalledWith('local-ws', {
      recentLinks: workspace?.recentLinks,
    });
  });

  it('leaves a localhost link to the running servers list', () => {
    openTerminalUrl('http://localhost:3000/', 'external', { workspaceId: 'local-ws' });

    expect(updateWorkspace).not.toHaveBeenCalled();
  });
});

describe('openTerminalUrl and an offered page', () => {
  it("settles the workspace's offer once its page opens, however it is reached", () => {
    useDevPreviewOffersStore.setState({ offers: {}, pending: {} });
    useDevPreviewOffersStore.getState().offer('local-ws', {
      kind: 'page',
      page: { url: 'http://localhost:3000/', executionLocation: 'workspace' },
    });

    openTerminalUrl('http://127.0.0.1:3000', 'external', { workspaceId: 'local-ws' });

    expect(useDevPreviewOffersStore.getState().pending).toEqual({});
  });
});

describe('openTerminalUrl in Komla', () => {
  beforeEach(() => {
    useLayoutStore.setState(useLayoutStore.getInitialState(), true);
    usePaneSurfacesStore.setState({ surfaces: {} });
    useLayoutStore.getState().setCurrentWorkspace('local-ws', 'term-1');
  });

  function browserPages(): string[] {
    return Object.values(usePaneSurfacesStore.getState().surfaces).flatMap((surface) =>
      surface.kind === 'browser' ? surface.browserTabs.map((tab) => tab.url) : []
    );
  }

  it("opens a link in the workspace's browser, a tab of its own at first", () => {
    openTerminalUrl('http://localhost:5173/', 'preview', {
      workspaceId: 'local-ws',
      executionLocation: 'workspace',
    });
    openTerminalUrl('https://example.com/', 'preview', { workspaceId: 'local-ws' });

    expect(useLayoutStore.getState().tabsByWorkspace['local-ws']).toHaveLength(2);
    expect(browserPages()).toEqual(['http://localhost:5173/', 'https://example.com/']);
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('opens a link in a new browser split beside the focused pane', () => {
    openTerminalUrl(
      'https://example.com/',
      { kind: 'split', direction: 'vertical' },
      { workspaceId: 'local-ws' }
    );

    const root = useLayoutStore.getState().layoutsByTab['local-ws']['term-1'];
    expect(getAllLeaves(root).map((leaf) => leaf.terminalId)[0]).toBe('term-1');
    expect(getAllLeaves(root)).toHaveLength(2);
    expect(browserPages()).toEqual(['https://example.com/']);
  });
});
