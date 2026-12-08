import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { ArrowLeft, RotateCcw, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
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
import type { KnowledgeTrashEntry } from '@/types';

type Confirmation =
  | { kind: 'delete'; entry: KnowledgeTrashEntry }
  | { kind: 'clear'; ids: number[] };

function TrashDeadline({ expiresAt, now }: { expiresAt: number | null; now: number }) {
  const { t, i18n } = useTranslation();
  if (expiresAt === null) return <>{t('knowledge.trashNoExpiration')}</>;
  const timestamp = new Date(expiresAt * 1000);
  const seconds = expiresAt - Math.floor(now / 1000);
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  let text: string;
  if (seconds <= 0) text = t('knowledge.trashAwaitingCleanup');
  else if (days > 0) {
    text =
      hours > 0
        ? t('knowledge.trashRemainingDaysHours', { days, hours })
        : t('knowledge.trashRemainingDays', { days });
  } else if (hours > 0) {
    text =
      minutes > 0
        ? t('knowledge.trashRemainingHoursMinutes', { hours, minutes })
        : t('knowledge.trashRemainingHours', { hours });
  } else if (minutes > 0) text = t('knowledge.trashRemainingMinutes', { minutes });
  else text = t('knowledge.trashRemainingUnderMinute');
  return (
    <time dateTime={timestamp.toISOString()} title={timestamp.toLocaleString(i18n.language)}>
      {text}
    </time>
  );
}

export function KnowledgeTrashPage() {
  const { t } = useTranslation();
  const [entries, setEntries] = useState<KnowledgeTrashEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; message: string }>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [confirmationError, setConfirmationError] = useState(false);
  const [busy, setBusy] = useState(false);
  const operationRunning = useRef(false);
  const mounted = useRef(false);
  const loadRequest = useRef(0);
  const [now, setNow] = useState(Date.now);

  const refresh = useCallback(async () => {
    if (!mounted.current) return;
    const request = ++loadRequest.current;
    try {
      const next = await invoke<KnowledgeTrashEntry[]>('list_knowledge_trash');
      if (mounted.current && request === loadRequest.current) {
        setEntries(next);
        setLoadFailed(false);
      }
    } catch {
      if (mounted.current && request === loadRequest.current) setLoadFailed(true);
    } finally {
      if (mounted.current && request === loadRequest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const subscribed = listen('knowledge-trash-expired', () => void refresh()).catch(() => {});
    const clock = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => {
      mounted.current = false;
      window.clearInterval(clock);
      void subscribed.then((unsubscribe) => {
        if (typeof unsubscribe === 'function') unsubscribe();
      });
    };
  }, [refresh]);

  const perform = async (
    action: () => Promise<number[]>,
    success: string,
    failure: string,
    destructive = false
  ) => {
    if (operationRunning.current) return;
    operationRunning.current = true;
    setBusy(true);
    setNotice(undefined);
    setConfirmationError(false);
    try {
      const removed = new Set(await action());
      if (!mounted.current) return;
      setEntries((previous) => previous.filter(({ id }) => !removed.has(id)));
      setConfirmation(undefined);
      setNotice({ kind: 'success', message: success });
    } catch {
      if (mounted.current) {
        if (destructive) setConfirmationError(true);
        else setNotice({ kind: 'error', message: failure });
      }
    } finally {
      await refresh();
      if (mounted.current) setBusy(false);
      operationRunning.current = false;
    }
  };

  const restore = (entry: KnowledgeTrashEntry) =>
    perform(
      async () => {
        const restored = await invoke<boolean>('set_knowledge_item_trashed', {
          id: entry.id,
          trashed: false,
        });
        if (!restored) throw new Error('Trash entry no longer exists');
        return [entry.id];
      },
      t('knowledge.trashRestored'),
      t('knowledge.restoreFailed')
    );
  const permanentlyDelete = (request: Confirmation) =>
    perform(
      async () => {
        if (request.kind === 'clear')
          return invoke<number[]>('clear_knowledge_trash', { ids: request.ids });
        await invoke('delete_knowledge_item', { id: request.entry.id });
        return [request.entry.id];
      },
      t('knowledge.trashDeleted'),
      t('knowledge.deleteFailed'),
      true
    );
  const openConfirmation = (request: Confirmation) => {
    setConfirmationError(false);
    setConfirmation(request);
  };
  const isClear = confirmation?.kind === 'clear';

  return (
    <div className="workspace-content h-full overflow-y-auto bg-[var(--bg-elevated)]">
      <section
        aria-labelledby="knowledge-trash-title"
        className="mx-auto w-full max-w-5xl px-4 pt-5 pb-8 sm:px-7"
      >
        <Button asChild size="sm" variant="ghost" className="-ml-2 mb-3 text-muted-foreground">
          <Link to="/knowledge">
            <ArrowLeft aria-hidden="true" />
            {t('knowledge.backToKnowledge')}
          </Link>
        </Button>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 id="knowledge-trash-title" className="text-xl font-semibold">
              {t('knowledge.trash')}
            </h1>
            <p className="mt-1 text-xs text-muted-foreground">{t('knowledge.trashDescription')}</p>
          </div>
          <Button
            type="button"
            variant="destructive"
            aria-label={t('knowledge.clearTrash')}
            disabled={busy || loadFailed || entries.length === 0}
            onClick={() => openConfirmation({ kind: 'clear', ids: entries.map(({ id }) => id) })}
          >
            <Trash2 aria-hidden="true" />
            {t('knowledge.clearTrash')}
          </Button>
        </div>
        {notice && (
          <p
            role={notice.kind === 'error' ? 'alert' : 'status'}
            className={
              notice.kind === 'error'
                ? 'mt-3 text-sm text-destructive'
                : 'mt-3 text-sm text-muted-foreground'
            }
          >
            {notice.message}
          </p>
        )}
        {loadFailed && (
          <div
            role="alert"
            className="mt-4 flex flex-wrap items-center gap-2 text-sm text-destructive"
          >
            {t('knowledge.trashLoadFailed')}
            <Button type="button" variant="outline" size="sm" onClick={() => void refresh()}>
              {t('knowledge.trashRetry')}
            </Button>
          </div>
        )}
        {loading ? (
          <p role="status" className="mt-6 text-sm text-muted-foreground">
            {t('knowledge.loading')}
          </p>
        ) : entries.length === 0 ? (
          !loadFailed && (
            <div className="mt-6 grid place-items-center gap-2 rounded-lg border border-dashed border-border px-4 py-12 text-center text-muted-foreground">
              <Trash2 aria-hidden="true" className="size-5" />
              <p className="text-sm">{t('knowledge.trashEmpty')}</p>
            </div>
          )
        ) : (
          <div className="mt-5 overflow-x-auto rounded-lg border border-border">
            <table
              aria-labelledby="knowledge-trash-title"
              className="w-full min-w-[28rem] table-fixed text-left text-sm"
            >
              <thead className="border-b border-border bg-muted/45 text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2.5">
                    {t('knowledge.trashArticle')}
                  </th>
                  <th scope="col" className="w-[20%] px-3 py-2.5">
                    {t('knowledge.trashOriginalGroup')}
                  </th>
                  <th scope="col" className="w-[26%] px-3 py-2.5">
                    {t('knowledge.trashRemaining')}
                  </th>
                  <th scope="col" className="w-40 px-3 py-2.5 text-right">
                    {t('knowledge.trashActions')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {entries.map((entry) => (
                  <tr key={entry.id} data-article-id={entry.id} className="hover:bg-muted/30">
                    <th scope="row" title={entry.title} className="truncate px-3 py-2 font-medium">
                      {entry.title}
                    </th>
                    <td
                      title={entry.group_name ?? undefined}
                      className="truncate px-3 py-2 text-xs text-muted-foreground"
                    >
                      {entry.group_name ?? t('knowledge.trashUnknownGroup')}
                    </td>
                    <td className="px-3 py-2 text-xs text-muted-foreground">
                      <TrashDeadline expiresAt={entry.expires_at} now={now} />
                    </td>
                    <td className="px-2 py-1.5">
                      <div className="flex justify-end gap-0.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={busy}
                          aria-label={t('knowledge.restoreArticle')}
                          onClick={() => void restore(entry)}
                        >
                          <RotateCcw aria-hidden="true" />
                          {t('knowledge.restore')}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={busy}
                          className="text-destructive"
                          aria-label={t('knowledge.permanentDelete')}
                          onClick={() => openConfirmation({ kind: 'delete', entry })}
                        >
                          {t('knowledge.permanentDelete')}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <AlertDialog
        open={confirmation !== undefined}
        onOpenChange={(open) => {
          if (!open && !operationRunning.current) setConfirmation(undefined);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t(isClear ? 'knowledge.clearTrash' : 'knowledge.permanentDelete')}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmation?.kind === 'clear'
                ? t('knowledge.clearTrashConfirm', { count: confirmation.ids.length })
                : t('knowledge.permanentDeleteArticle', { title: confirmation?.entry.title })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {confirmationError && (
            <p role="alert" className="text-sm text-destructive">
              {t('knowledge.deleteFailed')}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t('settings.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={(event) => {
                event.preventDefault();
                if (confirmation) void permanentlyDelete(confirmation);
              }}
            >
              {t(isClear ? 'knowledge.clearTrash' : 'knowledge.permanentDelete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
