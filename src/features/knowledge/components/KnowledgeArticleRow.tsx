import { useEffect, useRef, useState } from 'react';
import { Check, Pencil, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { cn } from '@/lib/utils';
import type { KnowledgeEntry } from '@/types';

interface Props {
  article: KnowledgeEntry;
  selected: boolean;
  deferPointerOpen: boolean;
  onOpen: (id: number) => void;
  onRename: (id: number, title: string) => Promise<void>;
  onTrash: (id: number) => void;
}

export function KnowledgeArticleRow({
  article,
  selected,
  deferPointerOpen,
  onOpen,
  onRename,
  onTrash,
}: Props) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const titleButton = useRef<HTMLButtonElement>(null);
  const savingRef = useRef(false);
  const focusTitle = useRef(false);
  const openTimer = useRef<number | undefined>(undefined);
  const editing = draft !== null;
  const deleteLabel = t('knowledge.moveToTrash');
  const renameLabel = t('knowledge.renameArticle');
  const cancelOpen = () => window.clearTimeout(openTimer.current);
  useEffect(() => () => window.clearTimeout(openTimer.current), []);
  useEffect(() => {
    if (editing) {
      input.current?.focus();
      input.current?.select();
    } else if (focusTitle.current) {
      titleButton.current?.focus();
      focusTitle.current = false;
    }
  }, [editing]);

  const startRename = () => {
    cancelOpen();
    setError(false);
    setDraft(article.title);
  };
  const endRename = (restoreFocus: boolean) => {
    focusTitle.current = restoreFocus;
    setDraft(null);
  };
  const remove = () => {
    cancelOpen();
    onTrash(article.id);
  };
  const actionClass =
    'pointer-events-none opacity-0 group-hover/article:pointer-events-auto group-hover/article:opacity-100 group-focus-within/article:pointer-events-auto group-focus-within/article:opacity-100';

  return (
    <li data-article-id={article.id}>
      {draft !== null ? (
        <form
          className="flex flex-wrap items-center gap-1 px-1"
          onBlur={(event) => {
            if (!savingRef.current && !event.currentTarget.contains(event.relatedTarget))
              endRename(false);
          }}
          onSubmit={async (event) => {
            event.preventDefault();
            const title = draft.trim();
            if (savingRef.current || !title) return;
            if (title === article.title) {
              endRename(true);
              return;
            }
            savingRef.current = true;
            setSaving(true);
            setError(false);
            try {
              await onRename(article.id, title);
              endRename(true);
            } catch {
              setError(true);
              input.current?.focus();
            } finally {
              savingRef.current = false;
              setSaving(false);
            }
          }}
        >
          <Input
            ref={input}
            aria-label={renameLabel}
            value={draft}
            readOnly={saving}
            aria-invalid={error}
            className="h-7 min-w-0 flex-1 px-1.5 text-xs"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !savingRef.current) {
                event.preventDefault();
                endRename(true);
              }
            }}
          />
          <Button
            type="submit"
            variant="ghost"
            size="icon-xs"
            aria-label={t('knowledge.save')}
            disabled={saving || !draft.trim()}
          >
            <Check aria-hidden="true" />
          </Button>
          {error && (
            <p role="alert" className="basis-full text-xs text-destructive">
              {t('knowledge.saveFailed')}
            </p>
          )}
        </form>
      ) : (
        <div
          className={cn(
            'group/article flex min-w-0 items-center gap-0.5 rounded-md pr-1',
            selected && 'bg-accent text-accent-foreground'
          )}
        >
          <ContextMenu
            modal={false}
            onOpenChange={(open) => {
              if (open) cancelOpen();
            }}
          >
            <ContextMenuTrigger asChild>
              <Button
                ref={titleButton}
                type="button"
                variant="ghost"
                size="sm"
                title={article.title}
                aria-current={selected ? 'true' : undefined}
                className={cn(
                  'h-7 min-w-0 flex-1 justify-start px-2 font-normal',
                  selected && 'font-medium'
                )}
                onClick={(event) => {
                  cancelOpen();
                  if (event.detail > 1) return;
                  // Keep normal opens immediate. Only delay a pointer click that would
                  // otherwise put a modal in the way of a second click.
                  if (deferPointerOpen && event.detail === 1) {
                    openTimer.current = window.setTimeout(() => onOpen(article.id), 300);
                  } else onOpen(article.id);
                }}
                onDoubleClick={startRename}
                onKeyDown={(event) => {
                  if (event.key === 'F2') {
                    event.preventDefault();
                    startRename();
                  }
                }}
              >
                <span className="min-w-0 truncate">{article.title}</span>
              </Button>
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuItem onSelect={startRename}>
                <Pencil aria-hidden="true" className="size-3.5" /> {renameLabel}
              </ContextMenuItem>
              <ContextMenuItem variant="destructive" onSelect={remove}>
                <Trash2 aria-hidden="true" className="size-3.5" /> {deleteLabel}
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className={cn(actionClass, 'hover:text-destructive')}
            aria-label={deleteLabel}
            title={deleteLabel}
            onClick={remove}
          >
            <Trash2 aria-hidden="true" />
          </Button>
        </div>
      )}
    </li>
  );
}
