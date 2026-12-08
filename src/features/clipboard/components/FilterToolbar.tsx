import { ArrowUpDown, SlidersHorizontal, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { useClipboard } from '@/hooks/useClipboard';

const types = [
  'all',
  'text',
  'image',
  'file',
  'sensitive',
  'snippet',
  'url',
  'email',
  'code',
  'phone',
] as const;
const dates = ['all', 'today', 'yesterday', 'week', 'month'] as const;
const sorts = [
  ['recent', 'sort.recent'],
  ['oldest', 'sort.oldest'],
  ['source_app', 'sort.sourceApp'],
] as const;

interface Props {
  clipboard: Pick<
    ReturnType<typeof useClipboard>,
    'activeFilter' | 'setActiveFilter' | 'timeRange' | 'setTimeRange' | 'sortMode' | 'setSortMode'
  >;
}

export function FilterToolbar({ clipboard }: Props) {
  const { t } = useTranslation();
  const count = Number(clipboard.activeFilter !== 'all') + Number(clipboard.timeRange !== null);
  const sortLabel = t(sorts.find(([mode]) => mode === clipboard.sortMode)?.[1] ?? 'sort.recent');
  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant={count ? 'secondary' : 'ghost'}
            size="sm"
            aria-label={t('clipboardWorkspace.filters')}
            title={t('clipboardWorkspace.filters')}
          >
            <SlidersHorizontal aria-hidden="true" />
            <span className="hidden sm:inline">{t('clipboardWorkspace.filters')}</span>
            {count > 0 && <span className="tabular-nums">{count}</span>}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>{t('filters.type')}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup
                value={clipboard.activeFilter}
                onValueChange={(value) =>
                  clipboard.setActiveFilter(value as (typeof types)[number])
                }
              >
                {types.map((type) => (
                  <DropdownMenuRadioItem key={type} value={type}>
                    {t(`filters.${type}`)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>{t('clipboardWorkspace.date')}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup
                value={clipboard.timeRange ?? 'all'}
                onValueChange={(value) => clipboard.setTimeRange(value === 'all' ? null : value)}
              >
                {dates.map((date) => (
                  <DropdownMenuRadioItem key={date} value={date}>
                    {t(`timeRange.${date}`)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('clipboardWorkspace.sort')}
            title={sortLabel}
          >
            <ArrowUpDown aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuRadioGroup
            value={clipboard.sortMode ?? 'recent'}
            onValueChange={(value) => clipboard.setSortMode(value === 'recent' ? null : value)}
          >
            {sorts.map(([value, label]) => (
              <DropdownMenuRadioItem key={value} value={value}>
                {t(label)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

export function ActiveClipboardFilters({ clipboard }: Props) {
  const { t } = useTranslation();
  const active = [
    clipboard.activeFilter !== 'all' && {
      key: 'type',
      label: t(`filters.${clipboard.activeFilter}`),
      remove: () => clipboard.setActiveFilter('all'),
    },
    clipboard.timeRange && {
      key: 'date',
      label: t(`timeRange.${clipboard.timeRange}`),
      remove: () => clipboard.setTimeRange(null),
    },
  ].filter((filter) => !!filter);
  if (active.length === 0) return null;
  return (
    <div
      role="group"
      aria-label={t('clipboardWorkspace.activeFilters')}
      className="flex flex-wrap items-center gap-1.5"
    >
      {active.map(({ key, label, remove }) => (
        <Button
          key={key}
          type="button"
          size="xs"
          variant="secondary"
          aria-label={t('clipboardWorkspace.removeFilter', { label })}
          onClick={remove}
        >
          {label}
          <X aria-hidden="true" />
        </Button>
      ))}
      {active.length > 1 && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => {
            clipboard.setActiveFilter('all');
            clipboard.setTimeRange(null);
          }}
        >
          {t('clipboardWorkspace.resetFilters')}
        </Button>
      )}
    </div>
  );
}
