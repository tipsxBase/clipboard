import type { ReactNode } from 'react';
import {
  PencilRuler,
  PanelsTopLeft,
  Calendar,
  Network,
  BookOpen,
  Clipboard,
  MessageSquare,
  Puzzle,
  Settings,
} from 'lucide-react';
import { useStore } from 'zustand';
import { viewPath, workspace } from '@/features/workspace/registry';
import { NavLink, useMatch } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { usePluginUpdates } from '@/features/plugins/updates';
import { Button } from '@/components/ui/button';
import { TooltipProvider } from '@/components/ui/tooltip';
import { RailTooltip } from './root-layout/RailTooltip';

const icons = {
  'pencil-ruler': PencilRuler,
  'panels-top-left': PanelsTopLeft,
  calendar: Calendar,
  network: Network,
};
const workspaces = [
  { path: '/', label: 'knowledge.tabClipboard', Icon: Clipboard },
  { path: '/knowledge', label: 'knowledge.tabKnowledge', Icon: BookOpen },
  { path: '/chat', label: 'chat.workspace', Icon: MessageSquare },
] as const;

function RailLink({
  path,
  label,
  hint = label,
  children,
}: {
  path: string;
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <RailTooltip label={hint}>
      <NavLink
        to={path}
        end={path === '/'}
        aria-label={label}
        className={({ isActive }) =>
          cn(
            'relative grid size-9 shrink-0 place-items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring',
            isActive
              ? 'bg-primary/10 text-primary before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-current'
              : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground'
          )
        }
      >
        {children}
      </NavLink>
    </RailTooltip>
  );
}

export function WorkspaceRail({
  onOpenSettings,
  children,
}: {
  onOpenSettings?: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const count = usePluginUpdates().size;
  const entries = useStore(workspace.store, (state) => state.entries);
  const items = [
    ...workspaces.map((item) => ({ ...item, label: t(item.label) })),
    ...entries.flatMap((entry) =>
      entry.activity
        ? [
            {
              path: viewPath(entry.id),
              label: entry.activity.title,
              Icon: icons[entry.activity.icon],
            },
          ]
        : []
    ),
  ];

  const pluginsLabel = t('plugins.title');
  const updateCount = count ? t('plugins.updateCount', { count }) : '';
  const inSettings = Boolean(useMatch('/settings/*'));
  const settingsLabel = t('actions.settings');

  return (
    <TooltipProvider>
      <aside className="workspace-rail flex h-full w-12 shrink-0 flex-col items-center gap-1 border-r border-border/40 bg-sidebar pb-2">
        <nav
          aria-label="Clipo"
          className="mb-auto flex min-h-0 flex-col items-center gap-1 overflow-y-auto"
        >
          {items.map(({ path, label, Icon }) => (
            <RailLink key={path} path={path} label={label}>
              <Icon className="size-[18px]" aria-hidden="true" />
            </RailLink>
          ))}
        </nav>
        <RailLink
          path="/plugins"
          label={pluginsLabel}
          hint={updateCount ? pluginsLabel + ' · ' + updateCount : pluginsLabel}
        >
          <Puzzle className="size-[18px]" aria-hidden />
          {count > 0 && (
            <span
              aria-hidden="true"
              className="absolute -right-0.5 top-0 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-[10px] font-medium text-primary-foreground"
            >
              {count}
            </span>
          )}
        </RailLink>
        {onOpenSettings && (
          <RailTooltip label={settingsLabel}>
            <Button
              type="button"
              variant="ghost"
              size="icon-lg"
              aria-current={inSettings ? 'page' : undefined}
              className={inSettings ? 'bg-primary/10 text-primary' : 'text-muted-foreground'}
              aria-label={settingsLabel}
              onClick={onOpenSettings}
            >
              <Settings aria-hidden="true" />
            </Button>
          </RailTooltip>
        )}
        {children && <div className="relative flex shrink-0">{children}</div>}
      </aside>
    </TooltipProvider>
  );
}
