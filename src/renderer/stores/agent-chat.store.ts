import { create } from 'zustand';

import type { AgentChatEvent, AgentChatState } from '../../shared/types/agent-chat';

interface AgentChatStoreState {
  /** The chats this window shows, by chat id, as main last reported them. */
  chats: Record<string, AgentChatState>;
  /** Takes in a chat's whole state, as starting it returns. */
  setChat: (state: AgentChatState) => void;
  applyEvent: (event: AgentChatEvent) => void;
}

export const useAgentChatStore = create<AgentChatStoreState>((set) => ({
  chats: {},

  // Main replies and sends events to a window in order, so an event that came first is older,
  // and holds only the entries that changed.
  setChat: (state) => set((store) => ({ chats: { ...store.chats, [state.chatId]: state } })),

  applyEvent: (event) =>
    set((store) => {
      const chat = store.chats[event.chatId];
      if (event.type === 'closed') {
        if (!chat) return store;
        const { [event.chatId]: _, ...chats } = store.chats;
        return { chats };
      }
      if (event.type === 'state') {
        // Its entries come in their own events.
        return {
          chats: {
            ...store.chats,
            [event.chatId]: { ...event.state, entries: chat?.entries ?? [] },
          },
        };
      }
      if (!chat) return store;
      const entries = [...chat.entries];
      const indexById = new Map(entries.map((entry, index) => [entry.id, index]));
      for (const entry of event.entries) {
        const index = indexById.get(entry.id);
        if (index === undefined) {
          indexById.set(entry.id, entries.length);
          entries.push(entry);
        } else {
          entries[index] = entry;
        }
      }
      return { chats: { ...store.chats, [event.chatId]: { ...chat, entries } } };
    }),
}));

let listening = false;

/** Listens for main's chat events, once per window. */
export function listenForAgentChatEvents(): void {
  if (listening) return;
  listening = true;
  window.api.onAgentChatEvent((event) => useAgentChatStore.getState().applyEvent(event));
}
