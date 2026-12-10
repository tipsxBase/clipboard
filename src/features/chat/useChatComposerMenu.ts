import { invoke } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';
import type { KnowledgeEntry, KnowledgePageResult, KnowledgeSidebarSearchHit } from '@/types';
import type { StagedChatSource } from './chatSources';
import { maskChatMentions } from './chatMentions';

export interface ChatComposerCommand {
  name: string;
  description: string;
  run: () => void;
}

type Choice =
  | { key: string; label: string; description?: string; kind: 'source'; source: StagedChatSource }
  | { key: string; label: string; description: string; kind: 'command'; run: () => void };

const articleLimit = 8;

export function composerTrigger(draft: string, caret: number) {
  const prefix = maskChatMentions(draft).slice(0, caret);
  const slash = prefix.match(/^\s*\/([a-z-]*)$/i);
  if (slash) return { mode: 'command' as const, query: slash[1], start: prefix.indexOf('/') };
  const mention = prefix.match(/(?:^|\s)@([^@\r\n\ufffc]{0,80})$/u);
  if (mention && !mention[1].startsWith('session:ses_'))
    return { mode: 'mention' as const, query: mention[1], start: prefix.lastIndexOf('@') };
}

async function findArticles(
  query: string
): Promise<{ entry: KnowledgeEntry; group?: { name: string } }[]> {
  if (!query) {
    const entries = await invoke<KnowledgeEntry[]>('list_knowledge_entries');
    return entries.slice(0, articleLimit).map((entry) => ({ entry }));
  }
  const page = await invoke<KnowledgePageResult<KnowledgeSidebarSearchHit>>(
    'search_knowledge_sidebar',
    { query, offset: 0, limit: articleLimit }
  );
  return page.items;
}

export function useChatComposerMenu(
  draft: string,
  caret: number,
  active: boolean,
  commands: readonly ChatComposerCommand[]
) {
  const [results, setResults] = useState<{ query: string; choices: Choice[]; failed?: boolean }>();
  const trigger = active && composerTrigger(draft, caret);
  const query = trigger ? trigger.query.trim() : '';
  const mentioning = trigger && trigger.mode === 'mention';

  useEffect(() => {
    if (!mentioning) return;
    let current = true;
    const request = () => {
      void findArticles(query).then(
        (articles) => {
          if (!current) return;
          const choices = articles.map<Choice>(({ entry, group }) => ({
            key: `note-${entry.id}`,
            kind: 'source',
            label: entry.title,
            description: group?.name,
            source: { kind: 'knowledge', id: entry.id, title: entry.title },
          }));
          setResults({ query, choices });
        },
        () => {
          if (current) setResults({ query, choices: [], failed: true });
        }
      );
    };
    const timer = query ? setTimeout(request, 120) : undefined;
    if (!query) request();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [mentioning, query]);

  if (!trigger) return { trigger, choices: [] as Choice[] };
  if (trigger.mode === 'command')
    return {
      trigger,
      choices: commands
        .filter((command) => command.name.startsWith(query.toLowerCase()))
        .map<Choice>((command) => ({
          key: command.name,
          label: `/${command.name}`,
          description: command.description,
          kind: 'command',
          run: command.run,
        })),
    };
  const matches = results?.query === query ? results : undefined;
  return {
    trigger,
    choices: matches?.choices ?? [],
    status: !matches ? 'mentionLoading' : matches.failed ? 'mentionError' : 'mentionEmpty',
  };
}
