import type { IBufferCell, IBufferLine, Terminal } from '@xterm/xterm';

function visibleText(row: IBufferLine | undefined, reusable: IBufferCell): string {
  if (!row) return '';
  let text = '';
  for (let i = 0; i < row.length; i++) {
    const cell = row.getCell(i, reusable);
    if (!cell?.getWidth()) continue;
    text += cell.isInvisible() ? ' '.repeat(cell.getWidth()) : cell.getChars() || ' ';
  }
  return text.trimEnd();
}

export function historySelection(element: HTMLElement): string | undefined {
  const view = element.querySelector('[data-native-history]');
  if (!view) return;
  const selection = element.ownerDocument.getSelection();
  return selection?.rangeCount && view.contains(selection.getRangeAt(0).commonAncestorContainer)
    ? selection.toString()
    : '';
}

/** xterm sends arrow keys in the alternate buffer when an app declines wheel
 * events. Show the terminal's primary history without modifying either buffer. */
export function installNativeScroll(terminal: Terminal, element: HTMLElement): void {
  let history: HTMLPreElement | undefined;
  let offset = 0;
  const close = () => {
    const focused = history && history === element.ownerDocument.activeElement;
    history?.remove();
    if (focused) terminal.focus();
    history = undefined;
    offset = 0;
  };
  terminal.buffer.onBufferChange(close);
  terminal.onResize(close);
  element.addEventListener(
    'keydown',
    (event) => {
      if (!history || ['Control', 'Meta', 'Shift', 'Alt'].includes(event.key)) return;
      if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === 'c' &&
        historySelection(element)
      ) {
        if (event.target === history && event.ctrlKey && event.shiftKey) {
          event.preventDefault();
          event.stopImmediatePropagation();
          window.api.copyToClipboard(historySelection(element)!);
        }
        return;
      }
      const fromHistory = event.target === history;
      close();
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
      } else if (
        fromHistory &&
        terminal.textarea &&
        (event.key.length > 1 || event.ctrlKey || event.metaKey || event.altKey)
      ) {
        // Focus redirects text input but cannot retarget this keydown.
        event.stopImmediatePropagation();
        if (!terminal.textarea.dispatchEvent(new KeyboardEvent('keydown', event)))
          event.preventDefault();
      }
    },
    true
  );
  element.addEventListener(
    'wheel',
    (event) => {
      const mode = terminal.modes.mouseTrackingMode;
      if (terminal.buffer.active.type !== 'alternate' || (mode !== 'none' && mode !== 'x10')) {
        close();
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      const height = element.querySelector('.xterm-screen')?.clientHeight || element.clientHeight;
      const line = height / terminal.rows || terminal.options.fontSize || 14;
      const unit = event.deltaMode === 1 ? line : event.deltaMode === 2 ? height : 1;
      offset -= event.deltaY * unit;
      if (offset <= 0) return close();
      if (!history) {
        const rows: string[] = [];
        const normal = terminal.buffer.normal;
        const reusable = normal.getNullCell();
        for (let i = 0; i < normal.length; i++) rows.push(visibleText(normal.getLine(i), reusable));
        while (rows.length && !rows.at(-1)) rows.pop();
        if (!rows.length) return close();
        for (let i = 0; i < terminal.rows; i++)
          rows.push(visibleText(terminal.buffer.active.getLine(i), reusable));
        const { theme, fontSize, fontFamily } = terminal.options;
        history = document.createElement('pre');
        history.dataset.nativeHistory = '';
        history.tabIndex = -1;
        history.addEventListener('copy', (event) => event.stopPropagation());
        history.addEventListener('mousedown', (event) => event.stopPropagation());
        history.textContent = rows.join('\n') + '\n';
        Object.assign(history.style, {
          position: 'absolute',
          inset: '0',
          zIndex: '20',
          margin: '0',
          overflow: 'hidden',
          background: theme?.background ?? '#000',
          color: theme?.foreground ?? '#fff',
          fontFamily,
          fontSize: fontSize + 'px',
          lineHeight: line + 'px',
          whiteSpace: 'pre',
          userSelect: 'text',
        });
        element.append(history);
      }
      const max = history.scrollHeight - history.clientHeight;
      offset = Math.min(max, offset);
      history.scrollTop = max - offset;
    },
    { capture: true, passive: false }
  );
}
