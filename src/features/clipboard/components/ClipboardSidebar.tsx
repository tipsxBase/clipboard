import { useRef, useState } from 'react';
import {
  Ellipsis,
  FolderOpen,
  History,
  Scissors,
  Pause,
  Pencil,
  Play,
  Plus,
  Trash2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import type { useClipboard } from '@/hooks/useClipboard';
import type { Collection } from '@/types';
import { CollectionEditorDialog, CollectionIcon } from './CollectionEditorDialog';

export function ClipboardSidebar({
  clipboard,
  isPaused,
  onTogglePause,
  collapsed,
}: {
  clipboard: ReturnType<typeof useClipboard>;
  isPaused: boolean;
  onTogglePause: () => void;
  collapsed: boolean;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState<Collection | null>();
  const [deleting, setDeleting] = useState<Collection>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const row =
    'h-8 min-w-0 justify-start gap-2 px-2 font-normal aria-current:bg-accent aria-current:font-medium aria-current:text-accent-foreground';
  const menuAction =
    'opacity-0 pointer-events-none group-hover/collection:opacity-100 group-hover/collection:pointer-events-auto group-focus-within/collection:opacity-100 group-focus-within/collection:pointer-events-auto data-[state=open]:opacity-100';

  return (
    <>
      <aside
        id="workspace-sidebar"
        aria-label={t('knowledge.tabClipboard')}
        hidden={collapsed}
        className={cn(
          'workspace-module-sidebar h-full shrink-0 flex-col overflow-hidden border-r border-border/60',
          collapsed ? 'hidden' : 'flex'
        )}
      >
        <nav
          aria-label={t('clipboardWorkspace.navigation')}
          className="min-h-0 flex-1 overflow-y-auto px-2 pt-2 pb-3"
        >
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn(row, 'w-full')}
            aria-current={
              clipboard.currentCollectionView === 'history' && clipboard.activeFilter !== 'snippet'
                ? 'true'
                : undefined
            }
            onClick={clipboard.openHistoryView}
          >
            <History aria-hidden="true" />
            {t('clipboardWorkspace.history')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn(row, 'mt-0.5 w-full')}
            aria-label={t('clipboardWorkspace.snippets')}
            aria-current={
              clipboard.currentCollectionView === 'history' && clipboard.activeFilter === 'snippet'
                ? 'true'
                : undefined
            }
            onClick={clipboard.openSnippetsView}
          >
            <Scissors aria-hidden="true" />
            {t('clipboardWorkspace.snippets')}
          </Button>
          <div className="mt-4 flex items-center justify-between gap-1 px-2">
            <h2 className="truncate text-xs font-medium text-muted-foreground">
              {t('actions.collections')}
            </h2>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t('clipboardWorkspace.newCollection')}
              title={t('clipboardWorkspace.newCollection')}
              onClick={() => setEditing(null)}
            >
              <Plus aria-hidden="true" />
            </Button>
          </div>
          <ul className="mt-1 space-y-0.5">
            <li>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className={cn(row, 'w-full')}
                aria-current={
                  clipboard.currentCollectionView === 'all_collections' ? 'true' : undefined
                }
                onClick={clipboard.openAllCollectionsView}
              >
                <FolderOpen aria-hidden="true" />
                {t('collections.allCollections')}
              </Button>
            </li>
            {clipboard.collections.map((collection) => {
              const active =
                clipboard.currentCollectionView === 'collection_detail' &&
                clipboard.activeCollectionId === collection.id;
              return (
                <li
                  key={collection.id}
                  className={cn(
                    'group/collection flex min-w-0 items-center gap-0.5 rounded-md pr-1',
                    active && 'bg-accent'
                  )}
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className={cn(row, 'flex-1')}
                    aria-current={active ? 'true' : undefined}
                    title={collection.name}
                    onClick={() => clipboard.openCollectionView(collection.id)}
                  >
                    <CollectionIcon collection={collection} />
                    <span className="truncate">{collection.name}</span>
                  </Button>
                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        className={menuAction}
                        aria-label={t('clipboardWorkspace.collectionActions', {
                          name: collection.name,
                        })}
                      >
                        <Ellipsis aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem className="gap-2" onSelect={() => setEditing(collection)}>
                        <Pencil className="size-3.5" aria-hidden="true" />
                        {t('collections.editCollection')}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className="gap-2 text-destructive"
                        onSelect={() => {
                          setFailed(false);
                          setDeleting(collection);
                        }}
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                        {t('actions.delete')}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </li>
              );
            })}
          </ul>
        </nav>
        <div className="shrink-0 border-t border-border/50 p-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn(
              row,
              'w-full text-muted-foreground',
              isPaused && 'text-amber-700 dark:text-amber-300'
            )}
            aria-label={t(isPaused ? 'actions.resumeRecording' : 'actions.pauseRecording')}
            title={t(isPaused ? 'actions.resumeRecording' : 'actions.pauseRecording')}
            onClick={onTogglePause}
          >
            {isPaused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
            {t(
              isPaused ? 'clipboardWorkspace.recordingPaused' : 'clipboardWorkspace.recordingActive'
            )}
          </Button>
        </div>
      </aside>

      {editing !== undefined && (
        <CollectionEditorDialog
          collection={editing}
          onClose={() => setEditing(undefined)}
          onSave={async (name, icon, color) => {
            if (editing) return clipboard.updateCollection(editing.id, name, icon, color);
            const created = await clipboard.createCollection(name);
            if (!created) return false;
            clipboard.openCollectionView(created.id);
            return true;
          }}
        />
      )}

      <AlertDialog
        open={deleting !== undefined}
        onOpenChange={(open) => {
          if (!open && !pending.current) setDeleting(undefined);
        }}
      >
        <AlertDialogContent className="w-[min(20rem,calc(100%-2rem))]">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('collections.deleteConfirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription className="wrap-anywhere">
              {t('collections.deleteConfirmDescription', { name: deleting?.name })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {failed && (
            <p role="alert" className="text-sm text-destructive">
              {t('collections.deleteFailed')}
            </p>
          )}
          <AlertDialogFooter className="flex-row flex-wrap justify-end py-3">
            <AlertDialogCancel disabled={busy}>{t('settings.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={async (event) => {
                event.preventDefault();
                if (!deleting || pending.current) return;
                pending.current = true;
                setBusy(true);
                setFailed(false);
                try {
                  if (await clipboard.deleteCollection(deleting.id)) setDeleting(undefined);
                  else setFailed(true);
                } finally {
                  pending.current = false;
                  setBusy(false);
                }
              }}
            >
              {t('actions.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
