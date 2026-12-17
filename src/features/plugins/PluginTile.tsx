import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowUpRight,
  CalendarDays,
  FileJson,
  Network,
  PencilRuler,
  Puzzle,
  ChevronRight,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { useStore } from 'zustand';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { viewPath, workspace } from '@/features/workspace/registry';

interface Tile {
  id: string;
  name: string;
  version?: string | null;
  publisher?: string;
  permissions: readonly string[];
  scope: string;
  digest?: string;
  status?: string;
  size?: number;
  plugin?: string;
  marketEditor?: string;
  children: ReactNode;
}

const icons = new Map([
  ['clipo.json-format', FileJson],
  ['clipo.daily', CalendarDays],
  ['clipo.canvas', PencilRuler],
  ['clipo.drawio', Network],
]);

export function PluginTile({
  id,
  name,
  version,
  publisher,
  permissions,
  scope,
  digest,
  status,
  size,
  plugin,
  marketEditor,
  children,
}: Tile) {
  const { t } = useTranslation();
  const Icon = icons.get(id) ?? Puzzle;
  const view = useStore(workspace.store, (s) =>
    s.entries.find((entry) => entry.installation === id)
  );
  const author = publisher ?? t('plugins.unknownPublisher');
  return (
    <Dialog>
      <article
        data-plugin={plugin}
        data-market-editor={marketEditor}
        data-plugin-id={id}
        className="group relative flex min-w-0 flex-col gap-3 rounded-xl border border-border/70 bg-card p-4 text-sm transition-colors hover:border-foreground/25"
      >
        <div className="flex items-center gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
            <Icon className="size-5" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="truncate font-semibold">{name}</h3>
            <div className="truncate text-xs text-muted-foreground">
              {author}
              {version && ' · v' + version}
              {size !== undefined && ' · ' + (size / 1048576).toFixed(1) + ' MiB'}
            </div>
          </div>
          <ChevronRight
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground"
          />
        </div>
        <p className="text-xs leading-5 text-muted-foreground">{scope}</p>
        <div className="relative z-10 mt-auto flex w-fit max-w-full flex-wrap items-center gap-2 empty:hidden">
          {status && <span className="text-xs text-muted-foreground">{status}</span>}
          {view && !marketEditor && (
            <Button size="sm" variant="secondary" asChild>
              <Link to={viewPath(view.id)}>
                {t('plugins.open')}
                <ArrowUpRight aria-hidden />
              </Link>
            </Button>
          )}
          {children}
        </div>
        <DialogTrigger asChild>
          <button
            type="button"
            className="absolute inset-0 cursor-pointer rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={t('plugins.details') + ' · ' + name}
          />
        </DialogTrigger>
      </article>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 pr-7">
            <Icon className="size-5 shrink-0" aria-hidden />
            <span className="break-all">{name}</span>
          </DialogTitle>
          <DialogDescription className="break-all">{id}</DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-3 text-sm [&_dt]:text-muted-foreground">
          {version && (
            <>
              <dt>{t('plugins.version')}</dt>
              <dd>{version}</dd>
            </>
          )}
          <dt>{t('plugins.publisher')}</dt>
          <dd className="break-all">{author}</dd>
          <dt>{t('plugins.permissions')}</dt>
          <dd className="flex flex-wrap gap-1">
            {permissions.map((permission) => (
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs" key={permission}>
                {permission}
              </code>
            ))}
            {!permissions.length && t('plugins.invalid')}
          </dd>
        </dl>
        <p className="text-sm leading-relaxed">{scope}</p>
        {digest && (
          <div className="space-y-1 border-t pt-3 text-xs text-muted-foreground">
            <p>SHA-256</p>
            <code className="select-text break-all">{digest}</code>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function PluginProgress({ percent }: { percent: number }) {
  const { t } = useTranslation();
  return (
    <span role="status" className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
      <progress
        aria-label={t('plugins.downloading')}
        className="h-1.5 w-24 max-w-full accent-primary"
        value={percent}
        max={100}
      />
      {percent < 100 ? t('plugins.downloading') + ' ' + percent + '%' : t('plugins.verifying')}
    </span>
  );
}
