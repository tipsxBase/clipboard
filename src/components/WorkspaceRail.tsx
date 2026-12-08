import { BookOpen, Clipboard, MessageSquare, Settings } from 'lucide-react';
import { NavLink } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

const workspaces = [
  { path: '/', label: 'knowledge.tabClipboard', Icon: Clipboard },
  { path: '/knowledge', label: 'knowledge.tabKnowledge', Icon: BookOpen },
  { path: '/chat', label: 'chat.workspace', Icon: MessageSquare },
] as const;

export function WorkspaceRail({ onOpenSettings }: { onOpenSettings?: () => void }) {
  const { t } = useTranslation();

  return (
    <aside className="workspace-rail flex h-full w-12 shrink-0 flex-col items-center gap-1 border-r border-border/40 bg-sidebar pb-2">
      <nav aria-label="Clipo" className="flex flex-col items-center gap-1">
        {workspaces.map(({ path, label, Icon }) => (
          <NavLink
            key={path}
            to={path}
            end={path === '/'}
            aria-label={t(label)}
            title={t(label)}
            className={({ isActive }) =>
              cn(
                'relative grid size-9 place-items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring',
                isActive
                  ? 'bg-primary/10 text-primary before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-current'
                  : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground'
              )
            }
          >
            <Icon className="size-[18px]" aria-hidden="true" />
          </NavLink>
        ))}
      </nav>
      {onOpenSettings && (
        <Button
          type="button"
          variant="ghost"
          size="icon-lg"
          className="mt-auto text-muted-foreground"
          title={t('actions.settings')}
          aria-label={t('actions.settings')}
          onClick={onOpenSettings}
        >
          <Settings aria-hidden="true" />
        </Button>
      )}
    </aside>
  );
}
