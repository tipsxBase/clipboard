import { Input } from '@/components/ui/input';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { openUrl } from '@tauri-apps/plugin-opener';
import { submission } from '../../../plugin-sdk/market';
import { invoke } from '@tauri-apps/api/core';
import { pluginStores, type PluginStatus } from './pluginStore';
import { MarketEditor } from './MarketEditor';
import { useLocalPlugins } from './localStore';

import { compareVersions } from '../../../plugin-sdk/catalog';

interface PluginItem {
  id: string;
  name: string;
  status: PluginStatus | null;
  editor: boolean;
  error: boolean;
  busy: boolean;
  render: (onInstalled: () => void) => ReactNode;
}

export function LocalPlugins({ cards = [] }: { cards?: PluginItem[] }) {
  const { t } = useTranslation();
  const {
    entries,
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
  const [market, setMarket] = useState(false);
  const [query, setQuery] = useState('');
  const matches = ({ id, name }: { id: string; name: string }) =>
    (name + ' ' + id).toLowerCase().includes(query.trim().toLowerCase());
  const unsupported = error === 'unsupported';
  const showInstalled = () => {
    setQuery('');
    setMarket(false);
  };
  const visibleCards = cards.filter(({ id, status, editor, error }) => {
    if (!market) return status === 'enabled' || status === 'disabled';
    if (status === 'invalid' || (!status && error)) return true;
    if (status !== 'available' && status !== 'missing') return false;
    // Offline files use the common picker even before the first catalog refresh.
    return !editor || (status === 'missing' && !views.some((row) => row.id === id));
  });
  const matchingCards = visibleCards.filter(matches);
  const matchingEntries = entries.filter(matches);
  const matchingViews = views
    .filter(matches)
    .filter((row) => !visibleCards.some((card) => card.id === row.id));
  const matchingCatalog = catalog.filter(matches);
  const empty =
    !matchingCards.length &&
    (market ? !matchingViews.length && !matchingCatalog.length : !matchingEntries.length);
  const loading = busy || cards.some((card) => card.busy && !card.status);
  return (
    <div className="space-y-2">
      <div className="flex items-center flex-wrap gap-2">
        {['installed', 'market'].map((key, i) => (
          <Button
            type="button"
            key={key}
            size="sm"
            variant={market === !!i ? 'secondary' : 'ghost'}
            aria-pressed={market === !!i}
            onClick={() => {
              if (market !== !!i) setQuery('');
              setMarket(!!i);
            }}
          >
            {t('plugins.' + key)}
          </Button>
        ))}
        {market && /Mac|Win/.test(navigator.platform) && (
          <Button
            type="button"
            size="sm"
            className="ml-auto"
            variant="outline"
            disabled={importing || busy || refreshing || cards.some((card) => card.busy)}
            onClick={() => void importPackage()}
          >
            {t(importing ? 'plugins.importing' : 'plugins.importPackage')}
          </Button>
        )}
      </div>
      {market && importError && (
        <p className="text-xs text-destructive" role="alert">
          {t('plugins.' + importError)}
        </p>
      )}
      {market && <p className="text-xs text-muted-foreground">{t('plugins.marketScope')}</p>}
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
      {market && (
        <>
          <div className="flex items-center flex-wrap gap-2 text-xs text-muted-foreground">
            <span className="mr-auto" role="status">
              {t(online ? 'plugins.officialCatalog' : 'plugins.offlineCatalog')}
            </span>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => void openUrl(submission)}
            >
              {t('plugins.submitPlugin')}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy || refreshing}
              onClick={() => void refreshMarket()}
            >
              {t(refreshing ? 'plugins.refreshingMarket' : 'plugins.refreshMarket')}
            </Button>
          </div>
          {refreshFailed && (
            <p className="text-xs text-destructive" role="alert">
              {t('plugins.refreshFailed')}
            </p>
          )}
        </>
      )}
      {(market || query || entries.length + visibleCards.length > 0) && (
        <Input
          value={query}
          placeholder={t('plugins.search')}
          aria-label={t('plugins.search')}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {matchingCards.map((card) => card.render(showInstalled))}
      {market &&
        matchingViews.map((row) => <MarketEditor key={row.id} row={row} refreshing={refreshing} />)}
      {market
        ? matchingCatalog.map((row) => {
            const current = entries.find((p) => p.id === row.id);
            const canInstall = !current || compareVersions(row.version, current.version) > 0;
            return (
              <div key={row.id} className="space-y-2 rounded-lg border p-3 text-sm">
                <strong className="break-all">
                  {row.name} · {row.version}
                </strong>
                <p className="text-xs text-muted-foreground">
                  {row.publisher} · {row.id} · selectedText
                </p>
                <p className="break-all text-xs text-muted-foreground">SHA-256 {row.sha256}</p>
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
              </div>
            );
          })
        : matchingEntries.map((row) => (
            <div key={row.id} className="space-y-2 rounded-lg border p-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <strong className="break-all">
                  {row.name} · {row.version}
                </strong>
                <span>
                  {t(
                    !row.digest
                      ? 'plugins.invalid'
                      : row.enabled
                        ? 'plugins.enabled'
                        : 'plugins.disabled'
                  )}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                {t(
                  row.contributes?.view.type === 'collection'
                    ? 'plugins.collectionScope'
                    : row.contributes
                      ? 'plugins.standaloneScope'
                      : 'plugins.localScope'
                )}
              </p>
              <details className="text-xs text-muted-foreground break-all">
                <summary className="cursor-pointer">{row.id} · SHA-256</summary>
                {row.digest}
              </details>
              <div className="flex flex-wrap gap-2">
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
              </div>
            </div>
          ))}
      {!loading && (!error || unsupported) && empty && (
        <p className="py-6 text-center text-sm text-muted-foreground">
          {t(!market && !query.trim() ? 'plugins.noneInstalled' : 'plugins.empty')}
        </p>
      )}
    </div>
  );
}
