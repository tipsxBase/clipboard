import { useMemo, useState, type ReactNode } from 'react';
import {
  CalendarPlus,
  Book,
  Bookmark,
  Box,
  Briefcase,
  Code,
  Folder,
  FolderOpen,
  Flag,
  Heart,
  Home,
  Lightbulb,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  Search,
  Star,
  Tag,
  Trash2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type { KnowledgeEntry, KnowledgeGroup, KnowledgeSidebarSearchHit } from '@/types';
import { useDailyStore } from '@/features/plugins/pluginStore';
import { WorkspaceProposal } from '@/features/plugins/WorkspaceProposal';
import { KnowledgeArticleRow } from './KnowledgeArticleRow';
import type { PageState } from '../hooks/useKnowledgePages';

const icons = {
  folder: Folder,
  star: Star,
  heart: Heart,
  bookmark: Bookmark,
  tag: Tag,
  box: Box,
  briefcase: Briefcase,
  home: Home,
  code: Code,
  book: Book,
  lightbulb: Lightbulb,
  pin: Pin,
  flag: Flag,
};
const colors = ['', '#ef4444', '#f97316', '#eab308', '#22c55e', '#3b82f6', '#8b5cf6', '#ec4899'];

interface Props {
  groups: KnowledgeGroup[];
  items: KnowledgeEntry[];
  selectedId?: number;
  expandedGroups: ReadonlySet<number>;
  searchQuery: string;
  groupsPage?: PageState<KnowledgeGroup>;
  groupArticles: ReadonlyMap<number, PageState<KnowledgeEntry>>;
  searchPage?: PageState<KnowledgeSidebarSearchHit>;
  onMoreGroups: () => void;
  onMoreArticles: (groupId: number) => void;
  onMoreSearch: () => void;
  onRetrySearch: () => void;
  onSearchChange: (query: string) => void;
  onToggleGroup: (id: number) => void;
  onOpenArticle: (id: number) => void;
  hasDirtyDraft: boolean;
  onRenameArticle: (id: number, title: string) => Promise<void>;
  onTrashArticle: (id: number) => void;
  onCreateGroup: (name: string) => Promise<void>;
  onDeleteGroup: (id: number) => Promise<void>;
  onUpdateGroup: (id: number, name: string, icon?: string, color?: string) => Promise<void>;
  onDailyCreated?: (group: KnowledgeGroup, id: number) => void;
  onAddDocument: (group: KnowledgeGroup) => void;
  actions?: ReactNode;
}

export function KnowledgeSidebar({
  groups,
  items,
  selectedId,
  expandedGroups,
  searchQuery,
  groupsPage,
  groupArticles,
  searchPage,
  onMoreGroups,
  onMoreArticles,
  onMoreSearch,
  onRetrySearch,
  onSearchChange,
  onToggleGroup,
  onOpenArticle,
  hasDirtyDraft,
  onRenameArticle,
  onTrashArticle,
  onCreateGroup,
  onDeleteGroup,
  onUpdateGroup,
  onDailyCreated,
  onAddDocument,
  actions,
}: Props) {
  const { t } = useTranslation();
  const dailyEnabled = useDailyStore((state) => state.status === 'enabled');
  const [daily, setDaily] = useState<KnowledgeGroup>();
  if (daily && (!dailyEnabled || !groups.some((g) => g.id === daily.id && g.name === daily.name)))
    setDaily(undefined);
  const [form, setForm] = useState<{ id?: number; name: string; icon: string; color: string }>();
  const [deleting, setDeleting] = useState<KnowledgeGroup>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [closedMatches, setClosedMatches] = useState<ReadonlySet<number>>(new Set());
  const byGroup = useMemo(() => {
    const grouped = new Map<number, KnowledgeEntry[]>();
    for (const item of items) {
      if (item.status !== 'active') continue;
      if (!grouped.has(item.knowledge_group_id)) grouped.set(item.knowledge_group_id, []);
      grouped.get(item.knowledge_group_id)!.push(item);
    }
    return grouped;
  }, [items]);
  const searching = Boolean(searchQuery.trim());
  const rootPage = searching ? searchPage : groupsPage;
  const loadingRoot = !rootPage || (!rootPage.loaded && !rootPage.failed);

  const renderArticle = (item: KnowledgeEntry) => (
    <KnowledgeArticleRow
      key={item.id}
      article={item}
      selected={item.id === selectedId}
      deferPointerOpen={hasDirtyDraft && item.id !== selectedId}
      onOpen={onOpenArticle}
      onRename={onRenameArticle}
      onTrash={onTrashArticle}
    />
  );
  const folderAction =
    'pointer-events-none opacity-0 group-hover/folder:pointer-events-auto group-hover/folder:opacity-100 group-focus-within/folder:pointer-events-auto group-focus-within/folder:opacity-100 data-[state=open]:opacity-100';

  const confirm = async () => {
    if (busy || (!deleting && !form?.name.trim())) return;
    setError('');
    setBusy(true);
    try {
      if (deleting) {
        await onDeleteGroup(deleting.id);
        setDeleting(undefined);
      } else if (form) {
        if (form.id) await onUpdateGroup(form.id, form.name.trim(), form.icon, form.color);
        else await onCreateGroup(form.name.trim());
        setForm(undefined);
      }
    } catch (error) {
      setError(
        t(
          String(error).includes('knowledge_group_not_empty')
            ? 'knowledge.groupNotEmpty'
            : 'knowledge.saveFailed'
        )
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label={t('knowledge.groups')} className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 px-3 pt-2">
        <h1 className="min-w-0 flex-1 truncate text-sm font-semibold text-muted-foreground">
          {t('knowledge.groups')}
        </h1>
        {actions}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t('knowledge.newGroup')}
          title={t('knowledge.newGroup')}
          onClick={() => {
            setError('');
            setForm({ name: '', icon: 'folder', color: '' });
          }}
        >
          <Plus aria-hidden="true" />
        </Button>
      </div>
      <div className="relative mx-3 my-2 shrink-0">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="search"
          value={searchQuery}
          onChange={(event) => {
            setClosedMatches(new Set());
            onSearchChange(event.target.value);
          }}
          aria-label={t('knowledge.searchPlaceholder')}
          placeholder={t('knowledge.searchPlaceholder')}
          className="h-7 pl-7 text-xs"
        />
      </div>
      <nav
        className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 pt-1"
        aria-label={t('knowledge.groups')}
      >
        {loadingRoot ? (
          <p role="status" className="px-2 py-2 text-xs text-muted-foreground">
            {t('knowledge.loading')}
          </p>
        ) : !rootPage?.failed && groups.length === 0 && !searching ? (
          <p className="px-2 py-2 text-xs text-muted-foreground">{t('knowledge.noGroups')}</p>
        ) : !rootPage?.failed && searching && byGroup.size === 0 ? (
          <p role="status" className="px-2 py-2 text-xs text-muted-foreground">
            {t('knowledge.noItems')}
          </p>
        ) : null}
        <ul className="space-y-0.5">
          {groups.map((group) => {
            const expanded = searching
              ? !closedMatches.has(group.id)
              : expandedGroups.has(group.id);
            const Icon =
              group.icon === 'folder' && expanded
                ? FolderOpen
                : (icons[group.icon as keyof typeof icons] ?? Folder);
            const addLabel = t('knowledge.newInGroup', { name: group.name });
            const branch = byGroup.get(group.id);
            const articlePage = searching ? undefined : groupArticles.get(group.id);
            const childrenId = `knowledge-group-articles-${group.id}`;
            return (
              <li key={group.id}>
                <div
                  className={cn(
                    'group/folder flex min-w-0 items-center gap-0.5 rounded-md pr-1',
                    expanded && 'bg-muted/55'
                  )}
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-w-0 flex-1 justify-start px-2 font-medium"
                    title={group.name}
                    aria-expanded={expanded}
                    aria-controls={childrenId}
                    onClick={() => {
                      if (!searching) onToggleGroup(group.id);
                      else
                        setClosedMatches((previous) => {
                          const next = new Set(previous);
                          if (next.has(group.id)) next.delete(group.id);
                          else next.add(group.id);
                          return next;
                        });
                    }}
                  >
                    <Icon aria-hidden="true" style={{ color: group.color || undefined }} />
                    <span className="truncate">{group.name}</span>
                  </Button>
                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        className={folderAction}
                        aria-label={t('knowledge.groupOptions', { name: group.name })}
                      >
                        <MoreHorizontal aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {dailyEnabled && onDailyCreated && (
                        <DropdownMenuItem
                          className="gap-2 text-xs"
                          onSelect={() => setDaily(group)}
                        >
                          <CalendarPlus aria-hidden="true" className="size-3.5 shrink-0" />
                          {t('plugins.createDaily')}
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem
                        className="gap-2 text-xs"
                        onSelect={() => {
                          setError('');
                          setForm({
                            id: group.id,
                            name: group.name,
                            icon: group.icon,
                            color: group.color ?? '',
                          });
                        }}
                      >
                        <Pencil aria-hidden="true" className="size-3.5 shrink-0" />
                        {t('knowledge.editGroup')}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className="gap-2 text-xs text-destructive"
                        onSelect={() => {
                          setError('');
                          setDeleting(group);
                        }}
                      >
                        <Trash2 aria-hidden="true" className="size-3.5 shrink-0" />
                        {t('knowledge.deleteGroup')}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className={folderAction}
                    aria-label={addLabel}
                    title={addLabel}
                    onClick={() => onAddDocument(group)}
                  >
                    <Plus aria-hidden="true" />
                  </Button>
                </div>
                <div id={childrenId} hidden={!expanded}>
                  {expanded && (
                    <ul className="ml-6 space-y-0.5 py-1">
                      {branch?.map(renderArticle)}
                      {!searching &&
                        (!articlePage || (!articlePage.loaded && !articlePage.failed)) && (
                          <li role="status" className="px-2 py-1 text-xs text-muted-foreground">
                            {t('knowledge.loading')}
                          </li>
                        )}
                      {articlePage?.loaded && !articlePage.failed && !branch && (
                        <li className="px-2 py-1 text-xs text-muted-foreground">
                          {t('knowledge.noItems')}
                        </li>
                      )}
                      {articlePage?.failed && (
                        <li role="status" className="px-2 py-1 text-xs text-destructive">
                          {t('knowledge.listLoadFailed')}
                        </li>
                      )}
                      {(articlePage?.has_more || articlePage?.failed) && (
                        <li>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="w-full justify-start px-2 text-xs text-muted-foreground"
                            aria-label={t(
                              articlePage.failed ? 'knowledge.trashRetry' : 'knowledge.moreArticles'
                            )}
                            disabled={articlePage.pending}
                            onClick={() => onMoreArticles(group.id)}
                          >
                            {t(
                              articlePage.pending
                                ? 'knowledge.loading'
                                : articlePage.failed
                                  ? 'knowledge.trashRetry'
                                  : 'knowledge.moreArticles'
                            )}
                          </Button>
                        </li>
                      )}
                    </ul>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        {rootPage?.failed && (
          <p role="status" className="px-2 py-1 text-xs text-destructive">
            {t(searching ? 'knowledge.searchLoadFailed' : 'knowledge.listLoadFailed')}
          </p>
        )}
        {(rootPage?.has_more || rootPage?.failed) && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="mt-1 w-full justify-start px-2 text-xs text-muted-foreground"
            aria-label={t(
              rootPage.failed
                ? 'knowledge.trashRetry'
                : searching
                  ? 'knowledge.moreSearchResults'
                  : 'knowledge.moreGroups'
            )}
            disabled={rootPage.pending}
            onClick={searching ? (rootPage.failed ? onRetrySearch : onMoreSearch) : onMoreGroups}
          >
            {t(
              rootPage.pending
                ? 'knowledge.loading'
                : rootPage.failed
                  ? 'knowledge.trashRetry'
                  : searching
                    ? 'knowledge.moreSearchResults'
                    : 'knowledge.moreGroups'
            )}
          </Button>
        )}
      </nav>
      <div className="shrink-0 border-t border-border/50 p-2">
        <Button
          asChild
          variant="ghost"
          size="sm"
          className="w-full justify-start px-2 text-muted-foreground"
        >
          <Link to="/knowledge/trash">
            <Trash2 aria-hidden="true" />
            {t('knowledge.trash')}
          </Link>
        </Button>
      </div>
      {daily && onDailyCreated && (
        <WorkspaceProposal
          target={{ kind: 'daily', group: daily, created: (id) => onDailyCreated(daily, id) }}
          close={() => setDaily(undefined)}
        />
      )}
      <Dialog
        open={!!form}
        onOpenChange={(open) => {
          if (!open && !busy) setForm(undefined);
        }}
      >
        <DialogContent className={form?.id ? 'w-sm' : 'w-xs'}>
          <DialogHeader>
            <DialogTitle>{t(form?.id ? 'knowledge.editGroup' : 'knowledge.newGroup')}</DialogTitle>
            <DialogDescription>{t('knowledge.groupNamePlaceholder')}</DialogDescription>
          </DialogHeader>
          {form && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void confirm();
              }}
              className="space-y-3"
            >
              <Input
                value={form.name}
                aria-label={t('knowledge.groupNamePlaceholder')}
                placeholder={t('knowledge.groupNamePlaceholder')}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
              />
              {form.id && (
                <>
                  <div className="flex flex-wrap gap-1">
                    {Object.entries(icons).map(([key, Icon]) => (
                      <Button
                        type="button"
                        key={key}
                        size="icon-sm"
                        variant={form.icon === key ? 'secondary' : 'ghost'}
                        aria-label={key}
                        aria-pressed={form.icon === key}
                        onClick={() => setForm({ ...form, icon: key })}
                      >
                        <Icon aria-hidden="true" />
                      </Button>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {colors.map((color) => (
                      <Button
                        type="button"
                        key={color}
                        size="icon-xs"
                        variant="outline"
                        style={color ? { background: color } : undefined}
                        aria-label={color || t('knowledge.colorDefault')}
                        aria-pressed={form.color === color}
                        className={cn(form.color === color && 'ring-2 ring-ring')}
                        onClick={() => setForm({ ...form, color })}
                      />
                    ))}
                  </div>
                </>
              )}
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              <DialogFooter className="flex-row flex-wrap justify-end py-3">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setForm(undefined)}
                >
                  {t('settings.cancel')}
                </Button>
                <Button type="submit" disabled={busy || !form.name.trim()}>
                  {t('knowledge.save')}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open && !busy) setDeleting(undefined);
        }}
      >
        <DialogContent className="w-xs">
          <DialogHeader>
            <DialogTitle>{t('knowledge.deleteGroup')}</DialogTitle>
            <DialogDescription className="wrap-anywhere">
              {deleting?.name} · {t('knowledge.onlyEmptyGroupsCanBeDeleted')}
            </DialogDescription>
          </DialogHeader>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter className="flex-row flex-wrap justify-end py-3">
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => setDeleting(undefined)}
            >
              {t('settings.cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              onClick={() => void confirm()}
            >
              {t('knowledge.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
