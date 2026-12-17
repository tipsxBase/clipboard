import { scriptSession, type Snapshot } from './scriptSession';
import { useTranslation } from 'react-i18next';
import { useStore, type StoreApi } from 'zustand';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useLocalPlugins, type LocalPlugin } from '../plugins/localStore';
import { workspace, type ViewSession } from './registry';

function StandalonePanel({
  id,
  persistent,
  store,
  send,
}: {
  id: string;
  persistent: boolean;
  store: StoreApi<Snapshot>;
  send: (action: string | null) => void;
}) {
  const { t } = useTranslation();
  const { frame, values, pending, failure } = useStore(store);
  const conflict = failure?.reason === 'conflict' || failure?.reason === 'missing';
  const primary = frame?.blocks.find((b) => b.type === 'button');
  return (
    <div className="mx-auto max-w-2xl space-y-5 px-6 py-5 text-sm [overflow-wrap:anywhere]">
      <div className="space-y-1 text-xs text-muted-foreground">
        <p>
          {t('plugins.standaloneLabel')} · <bdi>{id}</bdi>
        </p>
        <p>{t(persistent ? 'plugins.recordScope' : 'plugins.sessionOnly')}</p>
        {frame?.record && (
          <div className="flex items-center gap-3 pt-3">
            <h2
              className="min-w-0 flex-1 truncate text-base font-medium text-foreground"
              title={frame.record.summary}
            >
              {frame.record.summary}
            </h2>
            <span role="status" className={failure ? 'text-destructive' : ''}>
              {t(
                pending
                  ? 'plugins.recordSaving'
                  : failure
                    ? 'plugins.recordUnsaved'
                    : 'plugins.recordSaved'
              )}
            </span>
          </div>
        )}
        {persistent && !frame && !pending && !failure && <p>{t('plugins.chooseRecord')}</p>}
      </div>
      <form
        autoComplete="off"
        aria-busy={pending}
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (primary) send(primary.key);
        }}
      >
        {frame?.blocks.map((b, i) => {
          switch (b.type) {
            case 'heading':
              return (
                <h2 key={i} className="text-lg font-semibold">
                  {b.text}
                </h2>
              );
            case 'text':
              return (
                <p key={i} className="whitespace-pre-wrap text-muted-foreground">
                  {b.text}
                </p>
              );
            case 'list':
              return (
                <ul key={i} className="list-disc space-y-1 pl-5">
                  {b.items.map((item, j) => (
                    <li key={j}>{item}</li>
                  ))}
                </ul>
              );
            case 'field':
              return (
                <label key={b.key} className="block space-y-1.5 font-medium">
                  <span>{b.label}</span>
                  <Input
                    value={values[b.key]}
                    readOnly={pending}
                    maxLength={2048}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(e) =>
                      store.setState({ values: { ...values, [b.key]: e.target.value } })
                    }
                  />
                </label>
              );
            case 'check':
              return (
                <label key={b.key} className="flex items-center gap-2 rounded-md border px-3 py-2">
                  <input
                    className="size-4 shrink-0 accent-primary"
                    type="checkbox"
                    checked={b.checked}
                    disabled={pending}
                    onChange={() => send(b.key)}
                  />
                  <span className={b.checked ? 'text-muted-foreground line-through' : ''}>
                    {b.label}
                  </span>
                </label>
              );
            case 'button':
              return (
                <Button
                  key={b.key}
                  className="mr-2 h-auto max-w-full whitespace-normal py-2"
                  type={b === primary ? 'submit' : 'button'}
                  variant={b === primary ? 'default' : 'outline'}
                  disabled={pending}
                  onClick={b === primary ? undefined : () => send(b.key)}
                >
                  {b.label}
                </Button>
              );
          }
        })}
      </form>
      {pending && !frame?.record && (
        <p role="status" className="text-xs text-muted-foreground">
          {t('plugins.processingView')}
        </p>
      )}
      {failure && (
        <div role="alert" className="flex items-center gap-2 text-destructive">
          {t(
            conflict
              ? 'workspace.conflict'
              : failure.reason === 'quota'
                ? 'workspace.quota'
                : 'plugins.standaloneFailed'
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() => send(conflict ? null : failure.action)}
          >
            {t(conflict ? 'plugins.reloadRecord' : 'plugins.retry')}
          </Button>
        </div>
      )}
    </div>
  );
}

function workspaceSession(entry: LocalPlugin): ViewSession {
  const { store, send, ...session } = scriptSession(entry);
  return {
    ...session,
    panel: (
      <StandalonePanel id={entry.id} persistent={!!session.collection} store={store} send={send} />
    ),
  };
}

// Keep existing sessions when another plugin is changed or the catalog refreshes.
export function registerStandaloneViews() {
  const handles = new Map<string, { digest: string; unregister: () => void }>();
  function sync(entries: LocalPlugin[]) {
    const enabled = entries.filter((p) => p.enabled && p.digest && p.contributes);
    for (const [id, handle] of handles) {
      if (!enabled.some((p) => p.id === id && p.digest === handle.digest)) {
        handle.unregister();
        handles.delete(id);
      }
    }
    for (const entry of enabled) {
      if (handles.has(entry.id)) continue;
      const activity = entry.contributes?.activity ?? undefined;
      const handle = workspace.register({
        installation: entry.id,
        view: entry.contributes!.view.type,
        title: activity?.title ?? entry.name,
        activity,
        create: () => workspaceSession(entry),
      });
      handles.set(entry.id, { digest: entry.digest, unregister: handle.unregister });
    }
  }
  sync(useLocalPlugins.getState().entries);
  const unsubscribe = useLocalPlugins.subscribe(({ entries }, before) => {
    if (entries !== before.entries) sync(entries);
  });
  return () => {
    unsubscribe();
    sync([]);
  };
}
