import { demoTest as test, expect } from '../demo-fixtures';
import {
  launchPermissionWorkspace,
  prepAndCountdown,
  PROMPT,
  runDashboardSearch,
  runFileViewerShowcase,
  runOpener,
} from './workspace-launch-steps';

test.setTimeout(300_000); // 5 min — needs time for MCP finale

test.describe('Demo: Launching Workspaces', () => {
  test('workspace launch narrative', async ({
    appWindow,
    typeNaturally,
    pause,
    nativeKey,
    nativeDoubleTapShift,
  }) => {
    const ctx = { appWindow, typeNaturally, pause, nativeKey, nativeDoubleTapShift };

    await prepAndCountdown(ctx);

    await runOpener(ctx, {
      introLine1: 'Run and monitor isolated AI coding agents, side by side',
      introLine2: '\nWork on multiple things at once. No waiting. Watch every agent in real time.',
      mcpPrompt:
        'Redesign the website in site/ — spawn 5 komla workspaces, each with a different approach',
      splitModifiers: ['command down'], // Cmd+\ (vertical split)
      settleSeconds: 12,
    });

    // ── Workspace 2: Launch modes walkthrough ──
    // Marketing copy explains the launch mode picker while we cycle through
    // it and wrap back to the default mode. Then we wipe the copy and launch
    // with an empty prompt so Claude Code starts cleanly.
    await nativeKey(45, ['command down']); // Cmd+N
    await expect(appWindow.locator('[role="dialog"]')).toBeVisible();
    await pause(1);

    await typeNaturally(PROMPT, 'Bring any CLI agent — Claude Code, Codex, OpenCode, your own.');
    await pause(2);

    // Cycle launch modes (Default → Plan → Accept edits → Auto → Dangerously skip → Default).
    // Pause on each so the viewer registers the colored pill changing.
    await nativeKey(48, ['shift down']); // → Plan (blue)
    await pause(1);
    await nativeKey(48, ['shift down']); // → Accept edits (purple)
    await pause(1);
    await nativeKey(48, ['shift down']); // → Auto (orange)
    await pause(1);
    await nativeKey(48, ['shift down']); // → Dangerously skip (red)
    await pause(1);
    await nativeKey(48, ['shift down']); // → wraps back to default
    await pause(1.5);

    // Wipe the info copy slowly so the viewer sees what's happening.
    await appWindow.locator(PROMPT).focus();
    await nativeKey(0, ['command down']); // Cmd+A
    await pause(0.5);
    await nativeKey(51); // Backspace
    await pause(0.8);

    // Enter to launch with empty prompt on the default mode.
    await nativeKey(36); // Enter
    await pause(3);

    // Filter to :visible — the DOM has many hidden .xterm nodes from
    // MCP-spawned and trashed workspaces, so .last() and nth() both drift.
    await expect(appWindow.locator('.xterm:visible').first()).toBeVisible({ timeout: 10_000 });
    await pause(2);

    // ── Workspace 3: Trigger a permission notification ──
    await launchPermissionWorkspace(ctx, { prompt: 'Add a highlights section to the README' });

    // ── Dashboard search showcase ──
    // Exit the dashboard manually before Phase 2 starts.
    await runDashboardSearch(ctx);

    // ══════════════════════════════════════════════
    // PHASE 2 — File viewer + editing showcase
    // ══════════════════════════════════════════════
    await runFileViewerShowcase(ctx, {
      initialQuery: 'stay in control',
      contentQuery: 'every isolated agent',
      // Click the hidden textarea directly — clicking the wrapper can leave Monaco's input
      // target unfocused (or get yanked back to the file tree's focus-steal).
      editorSelector: '.monaco-editor textarea',
    });

    // ── Keep the app open indefinitely for manual interaction ──
    // eslint-disable-next-line no-empty
    await new Promise(() => {});
  });
});
