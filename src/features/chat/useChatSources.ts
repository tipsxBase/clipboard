import { create } from 'zustand';
import { chatSourceUrl, MAX_CHAT_SOURCES, type StagedChatSource } from './chatSources';

interface ChatSourceState {
  sources: StagedChatSource[];
  add: (sources: StagedChatSource[]) => boolean;
  remove: (sources: readonly StagedChatSource[]) => void;
}

export const useChatSources = create<ChatSourceState>((set, get) => ({
  sources: [],
  add: (sources) => {
    const merged = new Map(get().sources.map((source) => [chatSourceUrl(source), source]));
    for (const source of sources) merged.set(chatSourceUrl(source), source);
    if (merged.size > MAX_CHAT_SOURCES) return false;
    set({ sources: [...merged.values()] });
    return true;
  },
  remove: (sources) => {
    const removed = new Set(sources.map(chatSourceUrl));
    set((state) => ({
      sources: state.sources.filter((source) => !removed.has(chatSourceUrl(source))),
    }));
  },
}));
