import { LocalPlugins } from './LocalPlugins';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Puzzle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { pluginStores } from './pluginStore';

export function PluginSettings() {
  const { t } = useTranslation();
  const json = pluginStores.json();
  const daily = pluginStores.daily();
  const canvas = pluginStores.canvas();
  const drawio = pluginStores.drawio();
  const cards = [
    { key: 'json', id: 'clipo.json-format', name: 'JSON Format', state: json },
    { key: 'daily', id: 'clipo.daily', name: t('plugins.daily'), state: daily },
    { key: 'canvas', id: 'clipo.canvas', name: t('plugins.canvas'), state: canvas },
    { key: 'drawio', id: 'clipo.drawio', name: t('plugins.drawio'), state: drawio },
  ] as const;
  return (
    <section className="space-y-3">
      <h3 className="flex items-center gap-2 text-sm font-medium">
        <Puzzle className="size-4 text-muted-foreground" /> {t('plugins.title')}
      </h3>
      <LocalPlugins
        cards={cards.map(({ key, id, name, state }) => ({
          id,
          name,
          status: state.status,
          error: state.error,
          busy: state.busy,
          editor: key === 'canvas' || key === 'drawio',
          render: (onInstalled) => (
            <PluginCard key={id} id={key} name={name} state={state} onInstalled={onInstalled} />
          ),
        }))}
      />
    </section>
  );
}

function PluginCard({
  id,
  name,
  state,
  onInstalled,
}: {
  id: keyof typeof pluginStores;
  name: string;
  state: ReturnType<typeof pluginStores.json.getState>;
  onInstalled: () => void;
}) {
  const { t } = useTranslation();
  const { status, version, fallback, error, busy, progress, change, refresh, importView } = state;
  const editor = id === 'canvas' || id === 'drawio';
  const canImport = editor && /Mac|Win/.test(navigator.platform);
  const input = useRef<HTMLInputElement>(null);
  const install = async (file?: File) => {
    await change('install', file);
    if (pluginStores[id].getState().status === 'disabled') onInstalled();
  };
  return (
    <div data-plugin={id} className="space-y-2 rounded-lg border p-3">
      <div className="flex items-center justify-between gap-2 text-sm">
        <strong>
          {name}
          {editor ? (version && status !== 'missing' ? ' · ' + version : '') : ' · 1.0.0'}
        </strong>
        {status && status !== 'available' && <span>{t('plugins.' + status)}</span>}
      </div>
      <p className="text-xs text-muted-foreground">
        {t(id === 'json' ? 'plugins.scope' : 'plugins.' + id + 'Scope')}
      </p>
      <div className="flex flex-wrap gap-2">
        {!editor && status === 'available' && (
          <>
            <Button type="button" size="sm" disabled={busy} onClick={() => void install()}>
              {t('plugins.install')}
            </Button>
            <input
              hidden
              type="file"
              ref={input}
              accept=".js"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void install(file);
              }}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => input.current?.click()}
            >
              {t('plugins.local')}
            </Button>
          </>
        )}
        {status === 'disabled' && (
          <Button type="button" size="sm" disabled={busy} onClick={() => void change('enable')}>
            {t('plugins.enable')}
          </Button>
        )}
        {canImport && status === 'disabled' && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void importView()}
          >
            {t('plugins.viewFile')}
          </Button>
        )}
        {editor && (status === 'disabled' || status === 'missing') && fallback && (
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
        {status === 'enabled' && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void change('disable')}
          >
            {t('plugins.disable')}
          </Button>
        )}
        {status && status !== 'available' && (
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
        {error && (
          <Button type="button" size="sm" disabled={busy} onClick={() => void refresh()}>
            {t('plugins.retry')}
          </Button>
        )}
      </div>
      {editor && status === 'missing' && (
        <p className="text-xs text-muted-foreground">{t('plugins.missingHelp')}</p>
      )}
      {editor && progress !== null && (
        <p role="status" className="text-xs">
          {t('plugins.downloading')} {progress}%
        </p>
      )}
      {editor && (canImport || fallback) && (status === 'enabled' || status === 'disabled') && (
        <p className="text-xs text-muted-foreground">
          {t(status === 'enabled' ? 'plugins.viewDisableFirst' : 'plugins.viewReapprove')}
        </p>
      )}
      {error && (
        <p className="text-xs text-destructive" role="alert">
          {t(editor ? 'plugins.viewFailed' : 'plugins.failed')}
        </p>
      )}
    </div>
  );
}
