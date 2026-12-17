import { useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { CollectionLayout } from './CollectionLayout';
import { X } from 'lucide-react';
import { viewPath, workspace, type ViewSession } from './registry';

function Surface({ session, title }: { session: ViewSession; title: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const { t } = useTranslation();
  useLayoutEffect(() => {
    const element = ref.current!;
    try {
      element.focus();
      return session.attach(element);
    } catch {
      setFailed(true);
    }
  }, [session]);
  return (
    <div
      ref={ref}
      role="region"
      aria-label={title}
      tabIndex={-1}
      className="min-h-0 flex-1 overflow-auto outline-none"
    >
      {failed ? <p role="alert">{t('workspace.failed')}</p> : session.panel}
    </div>
  );
}

export function WorkspacePage() {
  const { t } = useTranslation();
  const { instanceId } = useParams();
  const navigate = useNavigate();
  const { entries } = useStore(workspace.store);
  const active = entries.find((entry) => entry.id === instanceId);
  const [error, setError] = useState<string>();
  const current = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    current.current = instanceId;
    setError(undefined);
    if (instanceId) {
      try {
        workspace.activate(instanceId);
      } catch {
        setError('workspace.failed');
      }
    }
    return () => {
      current.current = undefined;
    };
  }, [instanceId]);

  async function close(id: string) {
    try {
      if (!(await workspace.close(id)) || id !== current.current) return;
      const next = workspace.store.getState().recent[0];
      void navigate(next ? viewPath(next) : workspace.source, { replace: true });
    } catch {
      if (current.current) setError('workspace.closeFailed');
    }
  }

  const content = (
    <section
      className="workspace-content flex h-full min-w-0 flex-1 flex-col overflow-hidden"
      aria-label={active?.activity?.title ?? t('workspace.title')}
    >
      {active?.activity && !active.session?.collection && active.session && (
        <div className="flex items-center justify-between border-b px-3 py-2 text-sm">
          {active.title}
          <button
            type="button"
            aria-label={t('workspace.close', { title: active.title })}
            onClick={() => void close(active.id)}
          >
            <X className="size-4" />
          </button>
        </div>
      )}
      {!active?.activity && (
        <nav
          className="flex shrink-0 items-center gap-1 overflow-x-auto border-b p-1"
          aria-label={t('workspace.views')}
        >
          <Link
            className="shrink-0 rounded px-3 py-2 text-sm hover:bg-accent aria-[current=page]:bg-accent"
            to="/extensions"
            aria-current={!instanceId ? 'page' : undefined}
          >
            {t('workspace.title')}
          </Link>
          {entries
            .filter((entry) => entry.session && !entry.activity)
            .map((entry) => (
              <div
                key={entry.id}
                data-active={active === entry}
                className="flex shrink-0 items-center rounded hover:bg-accent data-[active=true]:bg-accent"
              >
                <Link
                  className="max-w-52 truncate px-3 py-2 text-sm aria-[current=page]:font-medium"
                  to={viewPath(entry.id)}
                  aria-current={active === entry ? 'page' : undefined}
                >
                  {entry.title}
                </Link>
                <button
                  type="button"
                  className="mr-1 rounded p-1 hover:bg-muted"
                  aria-label={t('workspace.close', { title: entry.title })}
                  onClick={() => void close(entry.id)}
                >
                  <X className="size-4" aria-hidden />
                </button>
              </div>
            ))}
        </nav>
      )}
      {error && (
        <p className="p-4 text-destructive" role="alert">
          {t(error)}
        </p>
      )}
      {active?.session && <Surface key={active.id} session={active.session} title={active.title} />}
      {!instanceId && (
        <div className="flex flex-col gap-1 overflow-auto p-4">
          {entries
            .filter((entry) => !entry.activity)
            .map((entry) => (
              <Link
                key={entry.id}
                className="rounded px-3 py-2 text-sm hover:bg-accent"
                to={viewPath(entry.id)}
              >
                {entry.title}
              </Link>
            ))}
        </div>
      )}
      {(!entries.length || (instanceId && !active) || (error && !active?.session)) && (
        <div className="space-y-3 p-6 text-sm">
          {!error && <p role="status">{t('workspace.unavailable')}</p>}
          <Link className="text-primary underline" to={workspace.source} replace>
            {t('workspace.return')}
          </Link>
        </div>
      )}
    </section>
  );
  if (!active?.session?.collection) return content;
  return (
    <CollectionLayout key={active.id} title={active.title} store={active.session.collection}>
      {content}
    </CollectionLayout>
  );
}
