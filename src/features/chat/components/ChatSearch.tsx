import { Archive, MessageSquare, Search, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { ChatSession } from '@/hooks/useAiChat';
import { cn } from '@/lib/utils';
import { searchChatSessions } from '../chatSessionGroups';

export function ChatSearch({
  sessions,
  loading,
  busy,
  onOpen,
}: {
  sessions: ChatSession[];
  loading: boolean;
  busy: boolean;
  onOpen: (session: ChatSession) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const activeRow = useRef<HTMLLIElement>(null);
  const listId = useId();
  const results = searchChatSessions(sessions, query, t('chat.new'));
  const index = Math.min(activeIndex, results.length - 1);
  const selected = results[index];

  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    activeRow.current?.scrollIntoView?.({ block: 'nearest' });
  }, [index, selected]);

  const updateQuery = (value: string) => {
    setQuery(value);
    setActiveIndex(0);
  };

  const handleKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (busy || event.nativeEvent.isComposing || event.keyCode === 229 || !selected) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      onOpen(selected);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex(
        Math.max(0, Math.min(results.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))
      );
    }
  };

  return (
    <>
      <div className="relative mx-3 mt-2 mb-2 shrink-0">
        <Search
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          ref={input}
          role="combobox"
          type="search"
          aria-label={t('chat.search')}
          aria-autocomplete="list"
          aria-expanded={Boolean(results.length)}
          aria-haspopup="listbox"
          aria-controls={listId}
          aria-activedescendant={selected ? `${listId}-${selected.id}` : undefined}
          placeholder={t('chat.searchPlaceholder')}
          value={query}
          className="h-10 rounded-lg pr-9 pl-9 [&::-webkit-search-cancel-button]:hidden"
          onChange={(event) => updateQuery(event.target.value)}
          onKeyDown={handleKey}
        />
        {query && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="absolute top-1.5 right-1.5 size-7 text-muted-foreground"
            aria-label={t('chat.clearSearch')}
            title={t('chat.clearSearch')}
            onClick={() => {
              updateQuery('');
              input.current?.focus();
            }}
          >
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2">
        {!query.trim() && results.length > 0 && (
          <p className="px-2.5 py-1 text-xs text-muted-foreground">{t('chat.recentSearch')}</p>
        )}
        <ul id={listId} role="listbox" aria-label={t('chat.search')} className="space-y-0.5">
          {results.map((session, itemIndex) => {
            const archived = Boolean(session.time?.archived);
            const Icon = archived ? Archive : MessageSquare;
            return (
              <li
                key={session.id}
                ref={itemIndex === index ? activeRow : undefined}
                id={`${listId}-${session.id}`}
                role="option"
                aria-selected={itemIndex === index}
                aria-disabled={busy || undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  if (!busy) onOpen(session);
                }}
                className={cn(
                  'flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 hover:bg-accent/70',
                  itemIndex === index && 'bg-[var(--accent-blue-soft)]',
                  busy && 'pointer-events-none opacity-60'
                )}
              >
                <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate" title={session.title}>
                  {session.title || t('chat.new')}
                </span>
                {archived && (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {t('chat.archived')}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
        {!results.length && (
          <p role="status" className="px-2.5 py-3 text-sm text-muted-foreground">
            {t(
              loading ? 'chat.sessionsLoading' : query.trim() ? 'chat.noMatches' : 'chat.noSessions'
            )}
          </p>
        )}
      </div>
    </>
  );
}
