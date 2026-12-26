import { expect, type Page } from '@playwright/test';

export const PROMPT = 'textarea[placeholder*="What should the agent work on"]';

export interface DemoContext {
  appWindow: Page;
  typeNaturally: (selector: string, text: string) => Promise<void>;
  pause: (seconds: number) => Promise<void>;
  nativeKey: (keyCode: number, modifiers?: string[]) => Promise<void>;
  nativeDoubleTapShift: (holdMs?: number, gapMs?: number) => void;
}

/** Wait for the main UI, dismiss the dashboard, and run the manual Monaco preload + recording countdown. */
export async function prepAndCountdown({ appWindow, pause }: DemoContext): Promise<void> {
  await expect(appWindow.getByRole('button', { name: /New Workspace/ })).toBeVisible({
    timeout: 15_000,
  });

  // Integrations (notifications, MCP) are pre-seeded by the fixture.
  // Close the dashboard to show the empty startup screen.
  await appWindow.keyboard.press('Escape');
  await pause(1);

  console.log(
    '\n--- Preload Monaco editor now (open & close a file), then start recording ---\n'
  );
  await pause(5);

  console.log('\n--- START RECORDING NOW — 10 second countdown... ---\n');
  await pause(5);
}

/** Opener: show marketing copy in the New Workspace dialog, launch Claude Code, spawn MCP workspaces, and split a pane. */
export async function runOpener(
  ctx: DemoContext,
  opts: {
    introLine1: string;
    introLine2: string;
    mcpPrompt: string;
    splitModifiers: string[];
    settleSeconds: number;
  }
): Promise<void> {
  const { appWindow, typeNaturally, pause, nativeKey } = ctx;

  await nativeKey(45, ['command down']); // Cmd+N
  await expect(appWindow.locator('[role="dialog"]')).toBeVisible();
  await pause(1);

  await typeNaturally(PROMPT, opts.introLine1);
  await pause(1.5);
  await typeNaturally(PROMPT, opts.introLine2);
  await pause(2);

  // Select all and delete slowly so the viewer sees what's happening.
  await appWindow.locator(PROMPT).focus();
  await nativeKey(0, ['command down']); // Cmd+A
  await pause(0.5);
  await nativeKey(51); // Backspace
  await pause(0.8);

  await nativeKey(36); // Enter
  await pause(3);

  // Wait for Claude Code to start up in the terminal.
  await expect(appWindow.locator('.xterm').first()).toBeVisible({ timeout: 10_000 });
  await pause(2);

  // Type the MCP prompt directly into Claude Code.
  const terminalInput = appWindow.locator('textarea[aria-label="Terminal input"]').first();
  await terminalInput.click({ force: true });
  await pause(0.3);

  await appWindow.keyboard.type(opts.mcpPrompt, { delay: 40 });
  await pause(1);
  await nativeKey(36); // Enter
  await pause(3);

  // Accept MCP permission prompt — arrow down to "allow all", then enter.
  await nativeKey(125); // ArrowDown
  await pause(0.3);
  await nativeKey(36); // Enter
  await pause(2);

  // Split pane while MCP workspaces spawn in the background.
  await nativeKey(42, opts.splitModifiers);
  await pause(1.5);

  // Cat a pre-seeded file in the new split pane.
  const splitTerminal = appWindow.locator('textarea[aria-label="Terminal input"]').last();
  await splitTerminal.focus();
  await pause(0.3);
  await appWindow.keyboard.type('cat workspace-setup.md', { delay: 40 });
  await pause(0.5);
  await nativeKey(36); // Enter
  await pause(3);

  await pause(opts.settleSeconds);
}

/** Dashboard search showcase: open dashboard, Cmd+F, type scattered query, then pause for manual demoing. */
export async function runDashboardSearch({ appWindow, pause, nativeKey }: DemoContext): Promise<void> {
  await nativeKey(31, ['command down', 'shift down']); // Cmd+Shift+O
  await pause(1.5);

  await nativeKey(3, ['command down']); // Cmd+F
  await pause(1);

  // Search for "search through old workspaces" — words are scattered in a workspace description.
  await appWindow.keyboard.type('search through old workspaces', { delay: 50 });
  await pause(3);

  // Give time for manual clicking around and demoing.
  await pause(30);
}

/** File search + inline Monaco edit + diff mode + commit showcase. */
export async function runFileViewerShowcase(
  ctx: DemoContext,
  opts: {
    initialQuery: string;
    contentQuery: string;
    editorSelector: string;
  }
): Promise<void> {
  const { appWindow, pause, nativeKey, nativeDoubleTapShift } = ctx;

  // Double-tap Shift via native flagsChanged CGEvents (compiled Swift binary).
  // Longer taps (200ms hold) so screen recording software can catch them.
  nativeDoubleTapShift(200, 200);
  await pause(1);

  await appWindow.keyboard.type(opts.initialQuery, { delay: 50 });
  await pause(1.5);

  // Tab to switch to content search mode.
  await nativeKey(48); // Tab
  await pause(1);

  await nativeKey(0, ['command down']); // Cmd+A to select previous text
  await pause(0.3);
  await appWindow.keyboard.type(opts.contentQuery, { delay: 50 });
  await pause(1.5);

  // Enter to open the file in the viewer.
  await nativeKey(36); // Enter
  await pause(3);

  // Focus the editor and append a line at the end of the file.
  await appWindow.locator(opts.editorSelector).first().click();
  await pause(0.5);
  await appWindow.keyboard.press('Meta+ArrowDown');
  await pause(0.5);
  await appWindow.keyboard.press('End');
  await pause(0.3);
  await appWindow.keyboard.press('Enter');
  await appWindow.keyboard.press('Enter');
  await appWindow.keyboard.type('PS: Inline edits, full-screen diff review.', {
    delay: 45,
  });
  await pause(1.5);

  // Save with Cmd+S.
  await nativeKey(1, ['command down']); // Cmd+S
  await pause(1.5);

  // Click outside the Monaco editor to unfocus it so the global shortcut works.
  await appWindow.locator('[data-testid="title-bar"]').click();
  await pause(0.3);

  // Switch to diff mode to show the change.
  await nativeKey(2, ['command down', 'shift down']); // Cmd+Shift+D
  await pause(5);

  // Close the file viewer with Escape.
  await nativeKey(53); // Escape
  await pause(1);

  // Run /commit in the Claude Code terminal.
  const termCommit = appWindow.locator('textarea[aria-label="Terminal input"]').first();
  await termCommit.click({ force: true });
  await pause(0.5);
  await appWindow.keyboard.type('commit my changes', { delay: 40 });
  await pause(0.5);
  await nativeKey(36); // Enter
  await pause(1);
}

/** Workspace 3: open New Workspace dialog, optionally wrap launch mode back to default, and submit prompt. */
export async function launchPermissionWorkspace(
  ctx: DemoContext,
  opts: { prompt: string; wrapFromRed?: boolean }
): Promise<void> {
  const { appWindow, typeNaturally, pause, nativeKey } = ctx;

  await nativeKey(45, ['command down']); // Cmd+N
  await expect(appWindow.locator('[role="dialog"]')).toBeVisible();
  await pause(0.8);

  await appWindow.locator(PROMPT).focus();
  if (opts.wrapFromRed) {
    await nativeKey(48, ['shift down']); // Shift+Tab → wraps red → default
    await pause(0.5);
  }

  await typeNaturally(PROMPT, opts.prompt);
  await pause(1.5);
  await nativeKey(36); // Enter
  await pause(5);
}
