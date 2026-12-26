import { isDoubleTapShortcut, useShortcutsStore } from '@/stores/shortcuts.store';

import { executeShortcutAction } from './shortcut-actions';

import type { IDisposable, editor as monacoEditor } from 'monaco-editor';

// Curated app shortcuts that don't conflict with Monaco's built-in keybindings.
const FORWARDED_ACTIONS = new Set([
  'workspace.new',
  'workspace.openFolder',
  'tab.newAgent',
  'commandCenter.open',
  'note.new',
  'promptDraft.toggle',
]);

export function addMonacoShortcutForwarding(
  editor: monacoEditor.IStandaloneCodeEditor
): IDisposable {
  return editor.onKeyDown((e) => {
    if (forwardAppShortcut(e.browserEvent)) {
      e.preventDefault();
      e.stopPropagation();
    }
  });
}

/** Runs a matching forwarded app shortcut from an editor keydown; returns whether one ran. */
export function forwardAppShortcut(event: KeyboardEvent): boolean {
  const { config, matchesEvent } = useShortcutsStore.getState();
  if (!config) return false;

  for (const action of FORWARDED_ACTIONS) {
    const shortcut = config.shortcuts[action];
    if (!shortcut) continue;
    if (isDoubleTapShortcut(shortcut)) continue;
    if (matchesEvent(action, event)) return executeShortcutAction(action);
  }
  return false;
}
