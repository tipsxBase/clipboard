import { useLocalPlugins, type LocalPlugin } from '@/features/plugins/localStore';
/**
 * QuickActionMenu Component - React version
 *
 * Dropdown menu for quick actions on clipboard items.
 */
import { useState, useMemo } from 'react';
import { Pencil, Zap } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { PluginPreview } from '@/features/plugins/PluginPreview';
import { usePluginStore } from '@/features/plugins/pluginStore';
import { useQuickActions } from '@/hooks/useQuickActions';
import type { ClipboardItem } from '@/types';

export interface QuickActionMenuProps {
  item: ClipboardItem;
  onActionDone?: () => void;
  onMenuOpen?: (isOpen: boolean) => void;
  onEdit?: () => void;
}

export function QuickActionMenu({ item, onActionDone, onMenuOpen, onEdit }: QuickActionMenuProps) {
  const { t } = useTranslation();
  const { getActionsForItem, executeAction } = useQuickActions();
  const [isOpen, setIsOpen] = useState(false);
  const [selected, setSelected] = useState<{ item: ClipboardItem; local?: LocalPlugin } | null>(
    null
  );
  const enabled = usePluginStore((state) => state.status === 'enabled');
  const installed = useLocalPlugins((s) => s.entries);
  const entries = useMemo(() => installed.filter((p) => !p.contributes), [installed]);
  const eligible = item.kind === 'text' && !!item.id && !item.is_sensitive;

  // A later re-enable or recycled row must never restart a previously selected action.
  if (
    selected &&
    (!eligible ||
      selected.item.id !== item.id ||
      selected.item.content !== item.content ||
      (selected.local
        ? !entries.some(
            (p) => p.enabled && p.id === selected.local?.id && p.digest === selected.local.digest
          )
        : !enabled))
  ) {
    setSelected(null);
  }

  const actions = useMemo(() => getActionsForItem(item), [getActionsForItem, item]);

  const handleOpenChange = (open: boolean) => {
    setIsOpen(open);
    onMenuOpen?.(open);
  };

  const handleAction = async (action: ReturnType<typeof getActionsForItem>[0]) => {
    const ok = await executeAction(action, item);
    if (ok && onActionDone) {
      onActionDone();
    }
  };

  if (actions.length === 0 && !onEdit && !(eligible && (enabled || entries.some((p) => p.enabled))))
    return null;

  return (
    <>
      <DropdownMenu open={isOpen} onOpenChange={handleOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button
            size="icon"
            variant="ghost"
            className="h-6 w-6 text-muted-foreground hover:text-primary"
            title={t('quickActions.title')}
            aria-label={t('quickActions.title')}
            onClick={(e) => e.stopPropagation()}
          >
            <Zap className="w-3.5 h-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="z-50 min-w-[160px]" sideOffset={4} align="end">
          {actions.map((action) => (
            <DropdownMenuItem
              key={action.id}
              className="relative flex cursor-pointer select-none items-center rounded-sm px-2 py-1.5 text-xs outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground"
              onClick={(e) => {
                e.stopPropagation();
                handleAction(action);
              }}
            >
              <span
                className="mr-2 text-[9px] uppercase font-bold tracking-wider px-1 py-0.5 rounded"
                style={{
                  backgroundColor:
                    action.kind === 'copy'
                      ? 'rgba(59, 130, 246, 0.1)'
                      : action.kind === 'open'
                        ? 'rgba(34, 197, 94, 0.1)'
                        : 'rgba(245, 158, 11, 0.1)',
                  color:
                    action.kind === 'copy'
                      ? '#3b82f6'
                      : action.kind === 'open'
                        ? '#22c55e'
                        : '#f59e0b',
                }}
              >
                {action.kind === 'copy' ? '⊕' : action.kind === 'open' ? '↗' : '✎'}
              </span>
              {t(action.labelKey)}
            </DropdownMenuItem>
          ))}
          {eligible && enabled && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-xs"
                onSelect={(event) => {
                  event.stopPropagation();
                  setSelected({ item });
                }}
              >
                {t('plugins.format')}
              </DropdownMenuItem>
            </>
          )}
          {eligible && entries.some((p) => p.enabled) && (
            <>
              <DropdownMenuSeparator />
              {entries
                .filter((p) => p.enabled)
                .map((local) => (
                  <DropdownMenuItem
                    key={local.id}
                    className="max-w-80 break-all text-xs"
                    onSelect={(e) => {
                      e.stopPropagation();
                      setSelected({ item, local });
                    }}
                  >
                    {local.name} · {local.id}
                  </DropdownMenuItem>
                ))}
            </>
          )}
          {onEdit && (
            <>
              {actions.length > 0 && <DropdownMenuSeparator />}
              <DropdownMenuItem
                className="gap-2 text-xs"
                onSelect={(event) => {
                  event.stopPropagation();
                  onEdit();
                }}
              >
                <Pencil className="size-3.5" aria-hidden="true" />
                {t('actions.edit')}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {eligible && selected && selected.item.id === item.id && (
        <PluginPreview
          item={selected.item}
          local={selected.local}
          close={() => setSelected(null)}
          done={onActionDone}
        />
      )}
    </>
  );
}

export default QuickActionMenu;
