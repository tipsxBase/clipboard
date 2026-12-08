import {
  Archive,
  ArchiveRestore,
  GitBranch,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { isMac } from '@/lib/is';
import type { ChatSession } from '@/hooks/useAiChat';
import { cn } from '@/lib/utils';
import { groupChatSessions } from '../chatSessionGroups';

interface SessionActions {
  pin: (session: ChatSession) => void;
  rename: (session: ChatSession) => void;
  archive: (session: ChatSession) => void;
  remove: (session: ChatSession) => void;
}

export function ChatSessionMenuItems({
  session,
  actions,
  disabled,
}: {
  session: ChatSession;
  actions: SessionActions;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const archived = Boolean(session.time?.archived);
  const pinned = Boolean(session.metadata?.clipoPinnedAt);
  const PinIcon = pinned ? PinOff : Pin;
  const ArchiveIcon = archived ? ArchiveRestore : Archive;

  return (
    <>
      {!archived && (
        <DropdownMenuItem
          className="gap-2 [&_svg]:size-4"
          disabled={disabled}
          onSelect={() => actions.pin(session)}
        >
          <PinIcon aria-hidden="true" />
          {t(pinned ? 'chat.unpin' : 'chat.pin')}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem
        className="gap-2 [&_svg]:size-4"
        disabled={disabled}
        onSelect={() => actions.rename(session)}
      >
        <Pencil aria-hidden="true" />
        {t('chat.rename')}
      </DropdownMenuItem>
      <DropdownMenuItem
        className="gap-2 [&_svg]:size-4"
        disabled={disabled}
        onSelect={() => actions.archive(session)}
      >
        <ArchiveIcon aria-hidden="true" />
        {t(archived ? 'chat.restore' : 'chat.archive')}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        disabled={disabled}
        className="gap-2 text-destructive focus:text-destructive [&_svg]:size-4"
        onSelect={() => actions.remove(session)}
      >
        <Trash2 aria-hidden="true" />
        {t('chat.delete')}
      </DropdownMenuItem>
    </>
  );
}

function SessionRow({
  session,
  title,
  selected,
  archived,
  busy,
  onOpen,
  actions,
}: {
  session: ChatSession;
  title: string;
  selected: boolean;
  archived: boolean;
  busy: boolean;
  onOpen: () => void;
  actions: SessionActions;
}) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const Icon =
    !archived && session.metadata?.clipoPinnedAt ? Pin : session.fork ? GitBranch : MessageSquare;
  const menuLabel = t('chat.sessionOptions', { title });

  return (
    <li
      onContextMenu={(event) => {
        if (busy) return;
        event.preventDefault();
        setMenuOpen(true);
      }}
      className={cn(
        'group flex min-w-0 items-center gap-0.5 rounded-md border border-transparent hover:bg-sidebar-accent/65 focus-within:bg-sidebar-accent/65',
        selected && 'border-[var(--accent-blue)]/15 bg-[var(--accent-blue-soft)]'
      )}
    >
      <button
        type="button"
        data-chat-session
        aria-current={selected ? 'true' : undefined}
        disabled={busy}
        title={title}
        className={cn(
          'flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-[13px] outline-offset-[-2px] focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default',
          selected && 'font-semibold'
        )}
        onClick={onOpen}
      >
        <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="truncate">{title}</span>
      </button>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={busy}
            aria-label={menuLabel}
            title={menuLabel}
            className={cn(
              'mr-0.5 size-7 shrink-0 text-muted-foreground focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:hover)]:opacity-0',
              (menuOpen || selected) && '[@media(hover:hover)]:opacity-100'
            )}
          >
            <MoreHorizontal className="size-3.5" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          <ChatSessionMenuItems session={session} disabled={busy} actions={actions} />
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

export function ChatSessionList({
  sessions,
  selectedId,
  archived,
  busy,
  loading,
  onSearch,
  onArchiveView,
  onNew,
  onOpen,
  actions,
}: {
  sessions: ChatSession[];
  selectedId: string | null;
  archived: boolean;
  busy: boolean;
  loading: boolean;
  onSearch: (trigger: HTMLElement) => void;
  onArchiveView: (archived: boolean) => void;
  onNew: () => void;
  onOpen: (id: string) => void;
  actions: SessionActions;
}) {
  const { t } = useTranslation();
  const listRef = useRef<HTMLDivElement>(null);
  const headingPrefix = useId();
  const groups = groupChatSessions(sessions, archived);

  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      !(event.target instanceof HTMLButtonElement) ||
      !event.target.hasAttribute('data-chat-session')
    )
      return;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const rows = [
      ...(listRef.current?.querySelectorAll<HTMLButtonElement>('[data-chat-session]:enabled') ??
        []),
    ];
    const index = rows.indexOf(event.target);
    const target =
      event.key === 'Home'
        ? rows[0]
        : event.key === 'End'
          ? rows[rows.length - 1]
          : rows[index + (event.key === 'ArrowDown' ? 1 : -1)];
    event.preventDefault();
    if (target) target.focus();
  };

  return (
    <>
      <div className="space-y-2.5 px-3 pt-3 pb-2">
        <Button
          type="button"
          variant="outline"
          className="h-9 w-full justify-start gap-2 border-border/70 bg-background/75 hover:bg-[var(--accent-blue-soft)]"
          disabled={busy}
          aria-label={t('chat.new')}
          onClick={onNew}
        >
          <Plus className="size-4 text-[var(--accent-blue)]" aria-hidden="true" />
          {t('chat.new')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="h-8 w-full justify-start gap-2 border border-border/60 px-2.5 text-xs text-muted-foreground"
          disabled={busy}
          aria-label={t('chat.search')}
          aria-haspopup="dialog"
          aria-keyshortcuts={isMac() ? 'Meta+K' : 'Control+K'}
          onClick={(event) => onSearch(event.currentTarget)}
        >
          <Search className="size-3.5" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-left">{t('chat.search')}</span>
          <kbd
            aria-hidden="true"
            className="rounded border border-border bg-background/75 px-1 text-[10px]"
          >
            {isMac() ? '⌘ K' : 'Ctrl K'}
          </kbd>
        </Button>
        <div className="grid grid-cols-2 gap-1 rounded-md bg-sidebar-accent/70 p-0.5">
          {[false, true].map((showArchive) => (
            <button
              key={String(showArchive)}
              type="button"
              aria-pressed={archived === showArchive}
              disabled={busy}
              className={cn(
                'min-h-7 min-w-0 truncate rounded-sm px-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring',
                archived === showArchive && 'bg-background font-medium text-foreground shadow-xs'
              )}
              onClick={() => onArchiveView(showArchive)}
            >
              {t(showArchive ? 'chat.archived' : 'chat.history')}
            </button>
          ))}
        </div>
      </div>
      <div
        ref={listRef}
        onKeyDown={moveFocus}
        className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-2 pb-3"
      >
        {groups.map(({ key, items }) => (
          <section key={key} aria-labelledby={`${headingPrefix}-${key}`}>
            <h2
              id={`${headingPrefix}-${key}`}
              className="px-2.5 pt-1 pb-1 text-xs font-medium text-muted-foreground"
            >
              {t(`chat.sessionGroups.${key}`)}
            </h2>
            <ul className="space-y-0.5">
              {items.map((item) => (
                <SessionRow
                  key={item.id}
                  session={item}
                  title={item.title || t('chat.new')}
                  selected={item.id === selectedId}
                  archived={archived}
                  busy={busy}
                  onOpen={() => onOpen(item.id)}
                  actions={actions}
                />
              ))}
            </ul>
          </section>
        ))}
        {!groups.length && (
          <p role="status" className="px-2.5 py-3 text-xs text-muted-foreground">
            {t(loading ? 'chat.sessionsLoading' : archived ? 'chat.noArchived' : 'chat.noSessions')}
          </p>
        )}
      </div>
    </>
  );
}
