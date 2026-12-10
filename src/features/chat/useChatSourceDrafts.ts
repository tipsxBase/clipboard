import { useEffect, useRef, useState } from 'react';
import { chatSourceUrl, MAX_CHAT_SOURCES, type StagedChatSource } from './chatSources';
import { useChatSources } from './useChatSources';

const key = 'clipo-chat-source-drafts';
const empty: StagedChatSource[] = [];

function readDrafts(): Record<string, StagedChatSource[]> {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
    return Object.fromEntries(
      Object.entries(data).flatMap(([id, value]) => {
        if ((id !== '' && !/^ses[\w-]+$/.test(id)) || !Array.isArray(value)) return [];
        const items = value
          .filter(
            (item): item is StagedChatSource =>
              item &&
              (item.kind === 'knowledge' || item.kind === 'clipboard') &&
              Number.isSafeInteger(item.id) &&
              item.id > 0 &&
              (item.title === undefined || typeof item.title === 'string')
          )
          .slice(0, MAX_CHAT_SOURCES);
        return items.length ? [[id, items]] : [];
      })
    );
  } catch {
    return {};
  }
}

export function useChatSourceDrafts(sessionKey: string) {
  const staged = useChatSources((state) => state.sources);
  const [drafts, setDrafts] = useState(readDrafts);
  const draftRef = useRef(drafts);

  useEffect(() => {
    try {
      const entries = Object.entries(drafts).filter(([, items]) => items.length);
      if (entries.length) localStorage.setItem(key, JSON.stringify(Object.fromEntries(entries)));
      else localStorage.removeItem(key);
    } catch {
      /* Keep the current source cards available in memory. */
    }
  }, [drafts]);

  function writeDraft(target: string, items: StagedChatSource[]) {
    draftRef.current = { ...draftRef.current, [target]: items };
    setDrafts(draftRef.current);
  }

  function add(items: readonly StagedChatSource[], target = sessionKey) {
    const merged = new Map(
      (draftRef.current[target] ?? empty).map((item) => [chatSourceUrl(item), item])
    );
    items.forEach((item) => merged.set(chatSourceUrl(item), item));
    if (merged.size > MAX_CHAT_SOURCES) return false;
    writeDraft(target, [...merged.values()]);
    return true;
  }

  useEffect(() => {
    if (!staged.length) return;
    const current = draftRef.current[sessionKey] ?? empty;
    const merged = new Map(current.map((item) => [chatSourceUrl(item), item]));
    staged.forEach((item) => merged.set(chatSourceUrl(item), item));
    if (merged.size > MAX_CHAT_SOURCES) return;
    writeDraft(sessionKey, [...merged.values()]);
    useChatSources.getState().remove(staged);
  }, [sessionKey, staged]);

  const remove = (items: readonly StagedChatSource[], target = sessionKey) => {
    const ids = new Set(items.map(chatSourceUrl));
    writeDraft(
      target,
      (draftRef.current[target] ?? empty).filter((item) => !ids.has(chatSourceUrl(item)))
    );
  };

  return {
    sources: drafts[sessionKey] ?? empty,
    add,
    remove,
    clear: (target: string) => writeDraft(target, []),
  };
}
