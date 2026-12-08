import { useRef, useState, type Ref } from 'react';
import { Ellipsis, Play, Plus, Trash2 } from 'lucide-react';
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
import type { useClipboard } from '@/hooks/useClipboard';
import { ActiveClipboardFilters, FilterToolbar } from './FilterToolbar';
import { SearchToolbar } from './SearchToolbar';

export function ClipboardListHeader({
  clipboard,
  searchRef,
  onNewSnippet,
  clearPinned,
  clearCollected,
  showPaused,
  onResume,
}: {
  clipboard: ReturnType<typeof useClipboard>;
  searchRef: Ref<HTMLInputElement>;
  onNewSnippet: () => void;
  clearPinned: boolean;
  clearCollected: boolean;
  showPaused: boolean;
  onResume: () => void;
}) {
  const { t } = useTranslation();
  const [confirm, setConfirm] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const inHistory = clipboard.currentCollectionView === 'history';
  const inSnippets = inHistory && clipboard.activeFilter === 'snippet';
  const collectionName = clipboard.collections.find(
    ({ id }) => id === clipboard.activeCollectionId
  )?.name;
  const title = inHistory
    ? t(inSnippets ? 'clipboardWorkspace.snippets' : 'clipboardWorkspace.history')
    : (collectionName ?? t('collections.allCollections'));
  const searchLabel = inHistory
    ? t(inSnippets ? 'clipboardWorkspace.searchSnippets' : 'clipboardWorkspace.searchHistory')
    : collectionName
      ? t('clipboardWorkspace.searchCollection', { name: collectionName })
      : t('clipboardWorkspace.searchAllCollections');

  return (
    <>
      <section
        aria-label={t('clipboardWorkspace.listControls')}
        className="shrink-0 space-y-2 border-b border-border/50 px-3 py-2 sm:px-4"
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="min-w-0 flex-[1_1_9rem]">
            <h1 className="truncate text-sm font-semibold" title={title}>
              {title}
            </h1>
            <p className="text-xs tabular-nums text-muted-foreground">
              {clipboard.isLoading
                ? t('knowledge.loading')
                : t('clipboardWorkspace.results', { count: clipboard.totalCount })}
            </p>
          </div>
          <div className="flex min-w-0 flex-[2_1_19rem] flex-wrap items-center gap-1.5">
            <SearchToolbar
              inputRef={searchRef}
              label={searchLabel}
              searchQuery={clipboard.searchQuery}
              onSearchChange={clipboard.setSearchQuery}
              searchCaseSensitive={clipboard.searchCaseSensitive}
              onCaseSensitiveChange={clipboard.setSearchCaseSensitive}
              searchRegex={clipboard.searchRegex}
              onRegexChange={clipboard.setSearchRegex}
            />
            <div className="ml-auto flex shrink-0 items-center gap-0.5">
              <FilterToolbar clipboard={clipboard} />
              {inSnippets && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onNewSnippet}
                  aria-label={t('actions.newSnippet')}
                >
                  <Plus aria-hidden="true" />
                  {t('actions.newSnippet')}
                </Button>
              )}
              {inHistory && !inSnippets && (
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('clipboardWorkspace.historyActions')}
                      title={t('clipboardWorkspace.historyActions')}
                    >
                      <Ellipsis aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      className="gap-2 text-destructive"
                      onSelect={() => {
                        setFailed(false);
                        setConfirm(true);
                      }}
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                      {t('actions.clearHistory')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          </div>
        </div>
        <ActiveClipboardFilters clipboard={clipboard} />
        {showPaused && (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            onClick={onResume}
            aria-label={t('actions.resumeRecording')}
          >
            <Play aria-hidden="true" />
            {t('clipboardWorkspace.recordingPaused')} · {t('actions.resumeRecording')}
          </Button>
        )}
      </section>
      <AlertDialog
        open={confirm && inHistory}
        onOpenChange={(open) => {
          if (!open && !pending.current) setConfirm(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('actions.clearHistory')}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>{t('clipboardWorkspace.clearScope')}</p>
                <ul className="list-inside list-disc space-y-1">
                  <li>
                    {t(
                      clearPinned
                        ? 'clipboardWorkspace.removePinned'
                        : 'clipboardWorkspace.keepPinned'
                    )}
                  </li>
                  <li>
                    {t(
                      clearCollected
                        ? 'clipboardWorkspace.removeCollected'
                        : 'clipboardWorkspace.keepCollected'
                    )}
                  </li>
                </ul>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {failed && (
            <p role="alert" className="text-sm text-destructive">
              {t('clipboardWorkspace.clearFailed')}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={clearing}>{t('settings.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={clearing}
              onClick={async (event) => {
                event.preventDefault();
                if (pending.current) return;
                pending.current = true;
                setClearing(true);
                setFailed(false);
                try {
                  if (await clipboard.clearHistory()) setConfirm(false);
                  else setFailed(true);
                } finally {
                  pending.current = false;
                  setClearing(false);
                }
              }}
            >
              {t('actions.clearHistory')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
