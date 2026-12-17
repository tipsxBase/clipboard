import { PluginTile, PluginProgress } from './PluginTile';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { type PackageEntry, compareRelease } from '../../../plugin-sdk/signed';
import { pluginStores } from './pluginStore';

export function MarketEditor({ row, refreshing }: { row: PackageEntry; refreshing: boolean }) {
  const { t } = useTranslation();
  const id = row.id === 'clipo.canvas' ? 'canvas' : 'drawio';
  const useEditor = pluginStores[id];
  const {
    status,
    version,
    busy,
    progress,
    error,
    download,
    change,
    refresh,
    importView,
    fallback,
  } = useEditor();
  const supported = /Mac|Win/.test(navigator.platform);
  const current =
    !!version &&
    compareRelease(version, row.version) >= 0 &&
    (status === 'enabled' || status === 'disabled');
  const enabled = status === 'enabled';
  const ready =
    status === 'available' || status === 'missing' || (status === 'disabled' && !current);
  return (
    <PluginTile
      id={row.id}
      marketEditor={id}
      name={row.name}
      version={row.version}
      publisher="Clipo"
      permissions={row.permissions}
      digest={row.sha256}
      size={row.size}
      scope={t('plugins.' + id + 'Scope')}
    >
      {!supported ? (
        <span>{t('plugins.editorPlatforms')}</span>
      ) : progress !== null ? (
        <PluginProgress percent={progress} />
      ) : current ? (
        <>
          <span>{t('plugins.installed')}</span>
          {!enabled && (
            <Button type="button" size="sm" disabled={busy} onClick={() => void change('enable')}>
              {t('plugins.enable')}
            </Button>
          )}
        </>
      ) : enabled ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void change('disable')}
        >
          {t('plugins.disable')}
        </Button>
      ) : ready ? (
        <Button
          type="button"
          size="sm"
          disabled={busy || refreshing}
          onClick={() => void download(row.version)}
        >
          {t(status === 'disabled' ? 'plugins.downloadUpdate' : 'plugins.downloadInstall')}
        </Button>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void refresh()}
        >
          {t('plugins.retry')}
        </Button>
      )}
      {status === 'missing' && fallback && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void importView(true)}
        >
          {t('plugins.viewRollback', { version: fallback })}
        </Button>
      )}
      {status === 'missing' && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => void change('uninstall')}
        >
          {t('plugins.uninstall')}
        </Button>
      )}
      {version && !current && status !== 'missing' && (
        <span className="text-xs text-muted-foreground">
          {t('plugins.installed')} · {version}
        </span>
      )}
      {status === 'missing' && <p className="text-xs">{t('plugins.missingHelp')}</p>}
      {enabled && !current && <p className="text-xs">{t('plugins.viewDisableFirst')}</p>}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {t('plugins.marketViewFailed')}
        </p>
      )}
    </PluginTile>
  );
}
