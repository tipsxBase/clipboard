import { Input } from '@/components/ui/input';
import { type ReactNode, useState, useEffect, useRef } from 'react';
import { Link, useOutletContext, useSearchParams } from 'react-router-dom';
import { useStore } from 'zustand';
import {
  Boxes,
  CircleArrowUp,
  Download,
  PackageCheck,
  RefreshCw,
  Search,
  Store,
  Upload,
} from 'lucide-react';
import { WorkspaceSidebar } from '@/components/root-layout/WorkspaceSidebar';
import type { WorkspaceOutletContext } from '@/components/root-layout/workspaceContext';
import { workspace, viewPath } from '../workspace/registry';
import { PluginTile, PluginProgress } from './PluginTile';
import { usePluginUpdates } from './updates';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { openUrl } from '@tauri-apps/plugin-opener';
import { submission } from '../../../plugin-sdk/market';
import { invoke } from '@tauri-apps/api/core';
import { pluginStores, type PluginStatus } from './pluginStore';
import { MarketEditor } from './MarketEditor';
import { useLocalPlugins, type LocalPlugin, type CatalogEntry } from './localStore';

import { compareVersions } from '../../../plugin-sdk/catalog';

interface PluginItem {
  id: string;
  name: string;
  status: PluginStatus | null;
  editor: boolean;
  error: boolean;
  busy: boolean;
  progress: number | null;
  fallback: string | null;
  render: (onInstalled: () => void) => ReactNode;
}

export function LocalPlugins({ cards = [] }: { cards?: PluginItem[] }) {
  const { t } = useTranslation();
  const {
    entries,
    download,
    busy,
    error,
    update,
    market: { rows: catalog, online, views },
    refreshFailed,
    refreshing,
    refreshMarket,
  } = useLocalPlugins();
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState('');
  const importPackage = async () => {
    setImporting(true);
    setImportError('');
    try {
      const id = await invoke<'text' | 'standalone' | 'clipo.canvas' | 'clipo.drawio' | null>(
        'import_plugin_package'
      );
      if (!id) return;
      if (id === 'text' || id === 'standalone') {
        await update();
        if (useLocalPlugins.getState().error) return;
      } else {
        const editor = id === 'clipo.canvas' ? pluginStores.canvas : pluginStores.drawio;
        await editor.getState().refresh();
        if (editor.getState().error) throw Error('refresh');
      }
      showInstalled();
    } catch (error) {
      const reason = String(error);
      setImportError(
        reason === 'unsupported'
          ? 'unsupported'
          : reason === 'conflict' || reason === 'busy'
            ? 'importConflict'
            : 'importFailed'
      );
    } finally {
      setImporting(false);
    }
  };
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab');
  const section = tab === 'market' || tab === 'updates' ? tab : 'installed';
  const market = section === 'market';
  const installed = section === 'installed';
  const updates = usePluginUpdates();
  const collapsed = useOutletContext<WorkspaceOutletContext>()?.sidebarCollapsed;
  const viewsInWorkspace = useStore(workspace.store, (s) => s.entries);
  const shortcuts = viewsInWorkspace.filter((entry) => !entry.activity);
  const [query, setQuery] = useState('');
  const active = useRef<{ section: string; query: string } | null>(null);
  useEffect(() => {
    active.current = { section, query };
    return () => {
      active.current = null;
    };
  }, [section, query]);
  useEffect(() => setQuery(''), [section]);
  const select = (key: string) => {
    setQuery('');
    if (section !== key) setParams(key === 'installed' ? {} : { tab: key });
  };
  const showInstalled = () => {
    // A background install must not interrupt a different tab or search.
    if (active.current?.section === section && active.current.query === query) select('installed');
  };
  const matches = ({ id, name }: { id: string; name: string }) =>
    (name + ' ' + id).toLowerCase().includes(query.trim().toLowerCase());
  const unsupported = error === 'unsupported';
  const visibleCards = cards.filter(({ id, status, editor, error }) => {
    if (installed) return status === 'enabled' || status === 'disabled';
    if (!market) return false;
    if (status === 'invalid' || (!status && error)) return true;
    if (status !== 'available' && status !== 'missing') return false;
    return !editor || (status === 'missing' && !views.some((row) => row.id === id));
  });
  const matchingCards = visibleCards.filter(matches);
  const matchingEntries = installed ? entries.filter(matches) : [];
  const showRelease = (row: CatalogEntry) =>
    !installed && (market || updates.has(row.id)) && matches(row);
  const matchingViews = views
    .filter(showRelease)
    .filter((row) => !visibleCards.some((card) => card.id === row.id));
  const matchingCatalog = catalog.filter(showRelease);
  const empty =
    !matchingCards.length &&
    !matchingEntries.length &&
    !matchingViews.length &&
    !matchingCatalog.length;
  const loading = busy || cards.some((card) => card.busy && !card.status);
  const sections = [
    ['installed', PackageCheck],
    ['market', Store],
    ['updates', CircleArrowUp],
  ] as const;
  const navigation = (
    <nav
      aria-label={t('plugins.title')}
      className={collapsed ? 'flex flex-wrap gap-1' : 'flex flex-col gap-1'}
    >
      {sections.map(([key, Icon]) => (
        <Button
          key={key}
          size="sm"
          variant={section === key ? 'secondary' : 'ghost'}
          className="justify-start gap-2"
          aria-pressed={section === key}
          onClick={() => select(key)}
        >
          <Icon aria-hidden />
          {t('plugins.' + key)}
          {key === 'updates' && updates.size > 0 && (
            <span className="ml-auto text-xs tabular-nums">{updates.size}</span>
          )}
        </Button>
      ))}
    </nav>
  );
  const downloading = cards
    .filter((c) => c.progress !== null)
    .map((c) => ({ id: c.id, name: c.name, percent: c.progress! }));
  if (download)
    downloading.push({
      ...download,
      name: catalog.find((c) => c.id === download.id)?.name ?? download.id,
    });
  const rollbackCards = cards.filter(
    (card) =>
      card.fallback && (card.status === 'disabled' || card.status === 'enabled') && matches(card)
  );
  const rollbackEntries = entries.filter(
    (row) => row.versions.some((v) => v !== row.version) && matches(row)
  );
  const editorBusy = cards.some((card) => card.busy);
  return (
    <div className="relative flex h-full min-w-0 overflow-hidden">
      <WorkspaceSidebar label={t('plugins.title')}>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
          <h1 className="px-2 py-1 text-sm font-semibold">{t('plugins.title')}</h1>
          {!collapsed && navigation}
          {shortcuts.length > 0 && (
            <div className="space-y-1 border-t pt-3">
              <h2 className="px-2 pb-1 text-xs text-muted-foreground">{t('plugins.tools')}</h2>
              {shortcuts.map((entry) => (
                <Link
                  className="block truncate rounded-md px-2 py-1.5 text-sm hover:bg-accent"
                  to={viewPath(entry.id)}
                  key={entry.id}
                >
                  {entry.title}
                </Link>
              ))}
            </div>
          )}
          <button
            type="button"
            className="mt-auto self-start px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
            onClick={() => void openUrl(submission)}
          >
            {t('plugins.submitPlugin')}
          </button>
        </div>
      </WorkspaceSidebar>
      <section
        className="workspace-content flex h-full min-w-0 flex-1 flex-col"
        aria-label={t('plugins.' + section)}
      >
        <header className="flex shrink-0 flex-wrap items-center gap-2 border-b px-5 py-3">
          <h2 className="mr-auto text-base font-semibold">{t('plugins.' + section)}</h2>
          {/Mac|Win/.test(navigator.platform) && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={importing || busy || refreshing || editorBusy}
              onClick={() => void importPackage()}
            >
              <Upload aria-hidden />
              {t(importing ? 'plugins.importing' : 'plugins.importPackage')}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || refreshing || importing || editorBusy}
            onClick={() => void refreshMarket()}
          >
            <RefreshCw className={refreshing ? 'animate-spin' : undefined} aria-hidden />
            {t(refreshing ? 'plugins.refreshingMarket' : 'plugins.refreshMarket')}
          </Button>
        </header>
        <div key={section} className="min-h-0 flex-1 space-y-4 overflow-auto p-5">
          {collapsed && navigation}
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              className="pl-9"
              type="search"
              value={query}
              placeholder={t('plugins.search')}
              aria-label={t('plugins.search')}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {market && (
            <p className="text-xs leading-5 text-muted-foreground">{t('plugins.marketScope')}</p>
          )}
          {importError && (
            <p className="text-xs text-destructive" role="alert">
              {t('plugins.' + importError)}
            </p>
          )}
          {refreshFailed && (
            <p className="text-xs text-destructive" role="alert">
              {t('plugins.refreshFailed')}
            </p>
          )}
          {error && (market || !unsupported) && (
            <div className="flex items-center gap-2 text-xs text-destructive" role="alert">
              {t('plugins.' + error)}
              {!unsupported && (
                <Button
                  size="xs"
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void update()}
                >
                  {t('plugins.retry')}
                </Button>
              )}
            </div>
          )}
          {downloading
            .filter(
              (item) =>
                !matchingViews.some((row) => row.id === item.id) &&
                !matchingCatalog.some((row) => row.id === item.id) &&
                !matchingCards.some((row) => row.id === item.id)
            )
            .map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/50 p-3 text-sm"
              >
                <Download className="size-4" aria-hidden />
                {item.name} <PluginProgress percent={item.percent} />
              </div>
            ))}
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] gap-3">
            {matchingCards.map((card) => card.render(showInstalled))}
            {matchingViews.map((row) => (
              <MarketEditor key={row.id} row={row} refreshing={refreshing} />
            ))}
            {matchingCatalog.map((row) => {
              const current = entries.find((p) => p.id === row.id);
              const canInstall =
                !current ||
                (!current.contributes && compareVersions(row.version, current.version) > 0);
              return (
                <PluginTile
                  key={row.id}
                  id={row.id}
                  name={row.name}
                  version={row.version}
                  publisher={row.publisher}
                  permissions={row.permissions}
                  digest={row.sha256}
                  scope={t('plugins.localScope')}
                >
                  {current && canInstall && (
                    <span className="text-xs text-muted-foreground">
                      {t('plugins.installed')} · {current.version}
                    </span>
                  )}
                  {download?.id === row.id ? (
                    <PluginProgress percent={download.percent} />
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      disabled={!canInstall || busy || refreshing || unsupported}
                      onClick={async () => {
                        await update(row);
                        if (!useLocalPlugins.getState().error) showInstalled();
                      }}
                    >
                      {t(
                        !current
                          ? 'plugins.install'
                          : canInstall
                            ? 'plugins.update'
                            : 'plugins.installed'
                      )}
                    </Button>
                  )}
                </PluginTile>
              );
            })}
            {matchingEntries.map((row) => (
              <InstalledPlugin
                key={row.id}
                row={row}
                release={catalog.find((item) => item.id === row.id)}
              />
            ))}
          </div>
          {!loading && (!error || unsupported) && empty && downloading.length === 0 && (
            <div className="flex flex-col items-center gap-3 py-12 text-center text-sm text-muted-foreground">
              <Boxes className="size-8 opacity-60" aria-hidden />
              <p>
                {t(
                  query.trim() || market
                    ? 'plugins.empty'
                    : installed
                      ? 'plugins.noneInstalled'
                      : online
                        ? 'plugins.noUpdates'
                        : 'plugins.checkUpdates'
                )}
              </p>
              {installed && !query.trim() && (
                <Button variant="outline" size="sm" onClick={() => select('market')}>
                  {t('plugins.browse')}
                </Button>
              )}
            </div>
          )}
          {section === 'updates' && (rollbackCards.length > 0 || rollbackEntries.length > 0) && (
            <details className="border-t pt-4">
              <summary className="cursor-pointer text-sm font-medium">
                {t('plugins.otherVersions')}
              </summary>
              <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] gap-3">
                {rollbackCards.map((card) => card.render(showInstalled))}
                {rollbackEntries.map((row) => (
                  <InstalledPlugin
                    key={row.id}
                    row={row}
                    release={catalog.find((item) => item.id === row.id)}
                  />
                ))}
              </div>
            </details>
          )}
        </div>
      </section>
    </div>
  );
}

function InstalledPlugin({ row, release }: { row: LocalPlugin; release?: CatalogEntry }) {
  const { t } = useTranslation();
  const { busy, update } = useLocalPlugins();
  const collection = row.contributes?.view.type === 'collection';
  const verified =
    release?.version === row.version &&
    ('contentSha256' in release ? release.contentSha256 : release.sha256) === row.digest;
  return (
    <PluginTile
      id={row.id}
      name={row.name}
      version={row.version}
      digest={row.digest}
      publisher={verified ? release.publisher : undefined}
      status={t(
        !row.digest ? 'plugins.invalid' : row.enabled ? 'plugins.enabled' : 'plugins.disabled'
      )}
      scope={t(
        collection
          ? 'plugins.collectionScope'
          : row.contributes
            ? 'plugins.standaloneScope'
            : 'plugins.localScope'
      )}
      permissions={
        !row.digest
          ? []
          : collection
            ? ['workspace.view', 'storage.private']
            : row.contributes
              ? ['workspace.view']
              : ['selectedText']
      }
    >
      <Button
        size="sm"
        type="button"
        variant={row.enabled ? 'outline' : 'default'}
        disabled={busy || !row.digest}
        onClick={() =>
          void update(
            row.enabled
              ? { action: 'disable', id: row.id }
              : { action: 'enable', id: row.id, digest: row.digest }
          )
        }
      >
        {t(row.enabled ? 'plugins.disable' : 'plugins.enable')}
      </Button>
      {row.versions
        .filter((v) => v !== row.version)
        .map((version) => (
          <Button
            type="button"
            key={version}
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void update({ action: 'switch', id: row.id, version })}
          >
            {t('plugins.switchVersion')} {version}
          </Button>
        ))}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={busy}
        onClick={() => void update({ action: 'uninstall', id: row.id })}
      >
        {t('plugins.uninstall')}
      </Button>
    </PluginTile>
  );
}
