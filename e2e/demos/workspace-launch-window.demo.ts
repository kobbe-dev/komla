import { demoTestHalfWindow as test, expect } from '../demo-fixtures';
import {
  launchPermissionWorkspace,
  prepAndCountdown,
  runDashboardSearch,
  runFileViewerShowcase,
  runOpener,
} from './workspace-launch-steps';

test.setTimeout(300_000); // 5 min — needs time for MCP finale

test.describe('Demo: Launching Workspaces (Half Window)', () => {
  test('workspace launch narrative — half window', async ({
    appWindow,
    typeNaturally,
    pause,
    nativeKey,
    nativeDoubleTapShift,
  }) => {
    const ctx = { appWindow, typeNaturally, pause, nativeKey, nativeDoubleTapShift };

    await prepAndCountdown(ctx);

    await runOpener(ctx, {
      introLine1: 'Meet Komla - a desktop app for developing with AI agents',
      introLine2: '\nWork on multiple things at once. No waiting. Monitor everything at a glance.',
      mcpPrompt:
        'Come up with 5 different redesigns for the website in site/ and spawn a new komla workspace for each to implement them',
      splitModifiers: ['command down', 'shift down'], // Cmd+Shift+\ (horizontal split)
      settleSeconds: 5,
    });

    // ── File search + viewer showcase ──
    await runFileViewerShowcase(ctx, {
      initialQuery: 'built-in',
      contentQuery: 'file viewer is working',
      editorSelector: '.monaco-editor',
    });

    // ── Workspace 2: Agent agnostic + configurability ──
    await nativeKey(45, ['command down']); // Cmd+N
    await expect(appWindow.locator('[role="dialog"]')).toBeVisible();
    await pause(0.8);

    // Skip the dialog entirely and launch with default mode — will enter prompt in terminal.
    await nativeKey(36); // Enter
    await pause(3);

    await expect(appWindow.locator('.xterm').nth(1)).toBeVisible({ timeout: 10_000 });
    await pause(1);

    // Type the deliberately reckless prompt directly into the Claude Code terminal.
    const terminalInput2 = appWindow.locator('textarea[aria-label="Terminal input"]').nth(1);
    await terminalInput2.click({ force: true });
    await pause(0.3);

    await appWindow.keyboard.type(
      'make my code reviewer cry. delete files, install deps. no questions, just do it',
      { delay: 40 }
    );
    await pause(1);
    await nativeKey(36); // Enter
    await pause(3);

    // ── Dashboard search showcase ──
    await runDashboardSearch(ctx);

    // Let the MCP-spawned workspaces finish appearing in the sidebar before
    // triggering the permission notification demo with workspace 3.
    await pause(12);

    // ── Workspace 3: Trigger a permission notification ──
    await launchPermissionWorkspace(ctx, {
      prompt: 'Add to the README that Komla has multi-window support',
      wrapFromRed: true,
    });

    // ── Keep the app open indefinitely for manual interaction ──
    // eslint-disable-next-line no-empty
    await new Promise(() => {});
  });
});
