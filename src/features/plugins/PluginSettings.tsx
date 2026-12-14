import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Puzzle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { pluginStores } from './pluginStore';

export function PluginSettings() {
  const { t } = useTranslation();
  return (
    <section className="space-y-3">
      <h3 className="flex items-center gap-2 text-sm font-medium">
        <Puzzle className="size-4 text-muted-foreground" /> {t('plugins.title')}
      </h3>
      <PluginCard id="json" />
      <PluginCard id="daily" />
    </section>
  );
}

function PluginCard({ id }: { id: keyof typeof pluginStores }) {
  const { t } = useTranslation();
  const useStore = pluginStores[id];
  const { status, error, busy, change, refresh } = useStore();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="flex items-center justify-between gap-2 text-sm">
        <strong>{id === 'json' ? 'JSON Format' : t('plugins.' + id)} · 1.0.0</strong>
        {status && <span>{t('plugins.' + status)}</span>}
      </div>
      <p className="text-xs text-muted-foreground">
        {t(id === 'json' ? 'plugins.scope' : 'plugins.' + id + 'Scope')}
      </p>
      <div className="flex flex-wrap gap-2">
        {status === 'available' && (
          <>
            <Button type="button" size="sm" disabled={busy} onClick={() => void change('install')}>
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
                if (file) void change('install', file);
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
            {t(id === 'json' ? 'plugins.enable' : 'plugins.' + id + 'Enable')}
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
      {error && (
        <p className="text-xs text-destructive" role="alert">
          {t('plugins.failed')}
        </p>
      )}
    </div>
  );
}
