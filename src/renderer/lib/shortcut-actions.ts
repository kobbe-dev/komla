/** Global shortcut action registry so xterm/Monaco key handlers can invoke app actions directly. */

type ActionHandler = (event?: KeyboardEvent) => void;

const actionHandlers = new Map<string, ActionHandler>();

export function registerShortcutAction(id: string, handler: ActionHandler): () => void {
  actionHandlers.set(id, handler);
  return () => {
    actionHandlers.delete(id);
  };
}

export function executeShortcutAction(id: string, event?: KeyboardEvent): boolean {
  const handler = actionHandlers.get(id);
  if (handler) {
    handler(event);
    return true;
  }
  return false;
}

export function hasShortcutAction(id: string): boolean {
  return actionHandlers.has(id);
}
