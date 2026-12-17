import { WorkspaceSidebar } from '@/components/root-layout/WorkspaceSidebar';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { useStore, type StoreApi } from 'zustand';
import { ChevronLeft, ChevronRight, Copy, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { CollectionClient, Page, Sort, Summary } from './collection';

const pageSize = 25;
type Edit = { op: 'create' } | { op: 'rename' | 'delete' | 'duplicate'; row: Summary };

export function CollectionLayout({
  store,
  title,
  children,
}: {
  store: StoreApi<CollectionClient | null>;
  title: string;
  children: ReactNode;
}) {
  const api = useStore(store);
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const record = params.get('record');
  const [page, setPage] = useState<Page>();
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>('recent');
  const [offset, setOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const [edit, setEdit] = useState<Edit>();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const selected = useRef<string | null>(null);
  const operation = useRef(false);
  const mounted = useRef(false);
  const requested = useRef(record);
  const [routeVersion, reconcile] = useState(0);
  useLayoutEffect(() => {
    mounted.current = true;
    requested.current = record;
    return () => {
      mounted.current = false;
    };
  }, [record]);
  const refresh = () => setReload((v) => v + 1);
  useEffect(() => {
    setLoaded(false);
    setPage(undefined);
    if (!api) return;
    let live = true;
    const stop = api.watch(() => {
      if (live) refresh();
    });
    void stop
      .then(() => {
        if (live) refresh();
      })
      .catch(() => {
        if (live) setError('workspace.failed');
      });
    return () => {
      live = false;
      void stop.then((dispose) => dispose()).catch(() => {});
    };
  }, [api]);
  useEffect(() => {
    if (!api) return;
    let live = true;
    void api
      .list(query, sort, offset, pageSize)
      .then((result) => {
        if (!live) return;
        if (offset && offset >= result.total) {
          setOffset(Math.max(0, offset - pageSize));
          return;
        }
        if (!operation.current) selected.current = result.selected;
        setPage(result);
        setLoaded(true);
      })
      .catch(() => {
        if (live) setError('workspace.failed');
      });
    return () => {
      live = false;
    };
  }, [api, query, sort, offset, reload]);

  // Back/forward can change the requested key during a native transition.
  // Finish the in-flight operation, then reconcile the latest route.
  useEffect(() => {
    if (!api || !loaded || operation.current) return;
    const previous = selected.current;
    if (!record || record === previous) {
      if (!record && previous) setParams({ record: previous }, { replace: true });
      return;
    }
    operation.current = true;
    setBusy(true);
    setError('');
    void api
      .select(record)
      .then((ok) => {
        if (!ok) throw new Error('save');
        selected.current = record;
      })
      .catch(() => {
        if (mounted.current && requested.current === record && store.getState() === api) {
          setParams(previous ? { record: previous } : {}, { replace: true });
          setError('workspace.switchFailed');
        }
      })
      .finally(() => {
        operation.current = false;
        if (mounted.current) {
          setBusy(false);
          if (requested.current !== record) reconcile((v) => v + 1);
          refresh();
        }
      });
  }, [api, record, loaded, routeVersion, setParams, store]);

  function ask(item: Edit) {
    setError('');
    setName(
      item.op === 'create'
        ? ''
        : item.op === 'duplicate'
          ? item.row.summary.slice(0, 54) + t('workspace.copySuffix')
          : item.row.summary
    );
    setEdit(item);
  }
  async function commit() {
    if (!edit || !api || operation.current) return;
    operation.current = true;
    setBusy(true);
    setError('');
    try {
      if (!(await api.flush())) throw 'save';
      if (!mounted.current || store.getState() !== api) return;
      let target: string | null = selected.current;
      let open = false;
      switch (edit.op) {
        case 'create':
          target = (await api.create(name.trim())).key;
          open = true;
          break;
        case 'duplicate':
          target = (await api.duplicate(edit.row, name.trim())).key;
          open = true;
          break;
        case 'rename':
          await api.rename(edit.row, name.trim());
          open = target === edit.row.key;
          break;
        case 'delete':
          await api.delete(edit.row);
          if (target === edit.row.key) {
            target = null;
            open = true;
          }
          break;
      }
      if (open && mounted.current && store.getState() === api) {
        if (!(await api.select(target))) throw 'save';
        if (!mounted.current || requested.current !== record) return;
        selected.current = target;
        setParams(target ? { record: target } : {}, {
          replace: edit.op === 'delete' || edit.op === 'rename',
        });
      }
      setEdit(undefined);
      if (edit.op === 'create' || edit.op === 'duplicate') {
        setQuery('');
        setSort('recent');
        setOffset(0);
      }
    } catch (reason) {
      setEdit(undefined);
      setError(
        reason === 'conflict'
          ? 'workspace.conflict'
          : reason === 'quota'
            ? 'workspace.quota'
            : reason === 'save'
              ? 'workspace.switchFailed'
              : 'workspace.operationFailed'
      );
    } finally {
      operation.current = false;
      setBusy(false);
      refresh();
    }
  }
  return (
    <div className="relative flex h-full overflow-hidden">
      <WorkspaceSidebar label={title}>
        <div className="flex min-h-0 flex-1 flex-col gap-2 p-2">
          <div className="flex items-center gap-1 px-1">
            <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h2>
            <Button size="sm" disabled={!api || busy} onClick={() => ask({ op: 'create' })}>
              <Plus />
              {t('workspace.create')}
            </Button>
          </div>
          <div className="relative">
            <Search className="absolute left-2 top-2.5 size-4 text-muted-foreground" />
            <Input
              type="search"
              className="pl-8"
              aria-label={t('workspace.search')}
              placeholder={t('workspace.search')}
              value={query}
              maxLength={64}
              onChange={(e) => {
                setQuery(e.target.value);
                setOffset(0);
              }}
            />
          </div>
          <div className="flex items-center justify-between px-1 text-xs text-muted-foreground">
            <span>{page?.total ?? '–'}</span>
            <select
              className="bg-transparent"
              aria-label={t('workspace.sort')}
              value={sort}
              onChange={(e) => {
                setSort(e.target.value as Sort);
                setOffset(0);
              }}
            >
              {(['recent', 'oldest', 'title'] as const).map((v) => (
                <option key={v} value={v}>
                  {t('workspace.order' + v)}
                </option>
              ))}
            </select>
          </div>
          {error && (
            <div role="alert" className="p-2 text-xs text-destructive">
              {t(error)}{' '}
              <button
                className="underline"
                onClick={() => {
                  setError('');
                  refresh();
                }}
              >
                {t('plugins.retry')}
              </button>
            </div>
          )}
          <ul className="min-h-0 flex-1 overflow-auto">
            {page?.items.map((row) => (
              <li
                key={row.key}
                data-active={page.selected === row.key}
                className="group flex items-center rounded-md hover:bg-accent data-[active=true]:bg-primary/10"
              >
                <button
                  className="min-w-0 flex-1 truncate px-2 py-2 text-left text-sm"
                  disabled={busy}
                  aria-current={page.selected === row.key ? 'true' : undefined}
                  title={row.summary}
                  onClick={() => setParams({ record: row.key })}
                >
                  {row.summary}
                </button>
                <div className="flex opacity-0 focus-within:opacity-100 group-hover:opacity-100 group-data-[active=true]:opacity-100">
                  {(
                    [
                      ['rename', Pencil],
                      ['duplicate', Copy],
                      ['delete', Trash2],
                    ] as const
                  ).map(([op, Icon]) => (
                    <button
                      key={op}
                      className="rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                      disabled={busy}
                      title={t('workspace.' + op)}
                      aria-label={t('workspace.' + op) + ' ' + row.summary}
                      onClick={() => ask({ op, row })}
                    >
                      <Icon className="size-3.5" />
                    </button>
                  ))}
                </div>
              </li>
            ))}
            {page?.total === 0 && (
              <li className="p-4 text-center text-xs text-muted-foreground">
                {t(query ? 'workspace.noResults' : 'workspace.empty')}
              </li>
            )}
          </ul>
          {page && page.total > pageSize && (
            <div className="flex items-center justify-between text-xs">
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={!offset}
                onClick={() => setOffset(offset - pageSize)}
                aria-label={t('workspace.prev')}
              >
                <ChevronLeft />
              </Button>
              {offset / pageSize + 1} / {Math.ceil(page.total / pageSize)}
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={offset + pageSize >= page.total}
                onClick={() => setOffset(offset + pageSize)}
                aria-label={t('workspace.next')}
              >
                <ChevronRight />
              </Button>
            </div>
          )}
        </div>
      </WorkspaceSidebar>
      {children}
      <Dialog
        open={!!edit}
        onOpenChange={(open) => {
          if (!open && !busy) setEdit(undefined);
        }}
      >
        {edit && (
          <DialogContent className="sm:max-w-sm">
            <DialogTitle>{t('workspace.' + edit.op)}</DialogTitle>
            <DialogDescription className="break-all">
              {edit.op === 'delete'
                ? t('workspace.deleteConfirm') + ' ' + edit.row.summary
                : t('workspace.name')}
            </DialogDescription>
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                void commit();
              }}
            >
              {edit.op !== 'delete' && (
                <Input
                  autoFocus
                  value={name}
                  disabled={busy}
                  maxLength={64}
                  aria-label={t('workspace.name')}
                  onChange={(e) => setName(e.target.value)}
                />
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setEdit(undefined)}
                >
                  {t('workspace.cancel')}
                </Button>
                <Button
                  type="submit"
                  variant={edit.op === 'delete' ? 'destructive' : 'default'}
                  disabled={busy || (edit.op !== 'delete' && !name.trim())}
                >
                  {t('workspace.' + edit.op)}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
