import { getRevealInFileManagerLabel } from '@/lib/platform-labels';
import { useFileListStore } from '@/stores/file-list.store';
import { useToastStore } from '@/stores/toast.store';

import { COPY_AT_PATH_KEYBINDING, formatAtPathWithLine } from './file-viewer-utils';

import type { editor as monacoEditor } from 'monaco-editor';

export async function addToGitignore(
  workingDirectory: string,
  pattern: string,
  onAdded?: () => void
): Promise<boolean> {
  try {
    let content = '';
    try {
      content = await window.api.readFile(workingDirectory, '.gitignore');
    } catch {
      // .gitignore doesn't exist yet
    }
    const lines = content.split('\n');
    if (lines.some((line) => line.trim() === pattern)) {
      useToastStore.getState().addToast(`"${pattern}" is already in .gitignore`, 'info');
      return false;
    }
    const newContent =
      content.endsWith('\n') || content === ''
        ? `${content}${pattern}\n`
        : `${content}\n${pattern}\n`;
    await window.api.writeFile(workingDirectory, '.gitignore', newContent);
    useToastStore.getState().addToast(`Added "${pattern}" to .gitignore`, 'success');
    if (onAdded) {
      onAdded();
    } else {
      const store = useFileListStore.getState();
      store.fetchFileList(workingDirectory).catch(() => {});
      store.fetchFileStatuses(workingDirectory).catch(() => {});
    }
    return true;
  } catch (err) {
    useToastStore
      .getState()
      .addToast(
        `Failed to update .gitignore: ${err instanceof Error ? err.message : 'Unknown error'}`,
        'error'
      );
    return false;
  }
}

export interface EditorContextActionsOptions {
  workingDirectory: string;
  isGitWorkspace: boolean;
  isRemoteWorkspace: boolean;
  getFilePath: () => string | null;
  save?: {
    dirtyKeyRef: { current: monacoEditor.IContextKey<boolean> | null };
    onSave: () => void | Promise<void>;
  };
  blame?: {
    id: string;
    label: string;
    onRun: () => void;
  };
  onShowFileHistory?: (filePath: string) => void;
  onRollback?: (filePath: string) => void | Promise<void>;
  onToggleUnchangedLines?: () => void;
  onOverrideFileTreeShortcut?: () => void;
}

export function registerEditorContextActions(
  editor: monacoEditor.IStandaloneCodeEditor,
  options: EditorContextActionsOptions
): void {
  const {
    workingDirectory,
    isGitWorkspace,
    isRemoteWorkspace,
    getFilePath,
    save,
    blame,
    onShowFileHistory,
    onRollback,
    onToggleUnchangedLines,
    onOverrideFileTreeShortcut,
  } = options;

  if (save) {
    const key = editor.createContextKey<boolean>('komla.isDirty', false);
    save.dirtyKeyRef.current = key;
    editor.addAction({
      id: 'save-file',
      label: 'Save',
      contextMenuGroupId: '1_modification',
      contextMenuOrder: 1,
      precondition: 'komla.isDirty',
      keybindings: [],
      run: () => {
        void save.onSave();
      },
    });
  }

  editor.addAction({
    id: 'copy-at-path',
    label: 'Copy @path',
    contextMenuGroupId: '9_cutcopypaste',
    contextMenuOrder: 3,
    keybindings: [COPY_AT_PATH_KEYBINDING],
    run: (ed) => {
      const filePath = getFilePath();
      if (!filePath) return;
      const atPath = formatAtPathWithLine(filePath, ed);
      window.api.copyToClipboard(atPath);
      useToastStore.getState().addToast(`Copied ${atPath}`, 'success');
    },
  });

  if (onToggleUnchangedLines) {
    editor.addAction({
      id: 'toggle-unchanged-lines',
      label: 'Toggle Unchanged Lines',
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 1.5,
      keybindings: [],
      run: onToggleUnchangedLines,
    });
  }

  if (blame) {
    editor.addAction({
      id: blame.id,
      label: blame.label,
      contextMenuGroupId: 'z_blame',
      contextMenuOrder: 1,
      keybindings: [],
      run: blame.onRun,
    });
  }

  if (isGitWorkspace && onShowFileHistory) {
    editor.addAction({
      id: 'show-file-history',
      label: 'File History',
      contextMenuGroupId: 'z_blame',
      contextMenuOrder: 2,
      keybindings: [],
      run: () => {
        const filePath = getFilePath();
        if (filePath) onShowFileHistory(filePath);
      },
    });
  }

  if (isGitWorkspace && onRollback) {
    editor.addAction({
      id: 'rollback-file',
      label: 'Rollback',
      contextMenuGroupId: 'z_blame',
      contextMenuOrder: 3,
      keybindings: [],
      run: () => {
        const filePath = getFilePath();
        if (filePath) return onRollback(filePath);
      },
    });
  }

  if (!isRemoteWorkspace) {
    editor.addAction({
      id: 'reveal-in-finder',
      label: getRevealInFileManagerLabel(),
      contextMenuGroupId: 'z_blame',
      contextMenuOrder: 4,
      keybindings: [],
      run: () => {
        const filePath = getFilePath();
        if (filePath) window.api.showItemInFolder(`${workingDirectory}/${filePath}`);
      },
    });
  }

  if (isGitWorkspace && !isRemoteWorkspace) {
    editor.addAction({
      id: 'add-to-gitignore',
      label: 'Add to .gitignore',
      contextMenuGroupId: 'z_blame',
      contextMenuOrder: 5,
      keybindings: [],
      run: () => {
        const filePath = getFilePath();
        if (filePath) return void addToGitignore(workingDirectory, filePath);
      },
    });
  }

  if (onOverrideFileTreeShortcut) {
    // KeyMod.CtrlCmd=2048, KeyMod.Shift=1024, KeyCode.KeyE=35
    editor.addAction({
      id: 'override-cmd-shift-e',
      label: 'Toggle File Tree',
      keybindings: [2048 | 1024 | 35],
      run: onOverrideFileTreeShortcut,
    });
  }
}
