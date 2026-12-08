import { Search, Ellipsis } from 'lucide-react';
import type { Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

export function SearchToolbar({
  inputRef,
  label,
  searchQuery,
  onSearchChange,
  searchCaseSensitive,
  onCaseSensitiveChange,
  searchRegex,
  onRegexChange,
}: {
  inputRef: Ref<HTMLInputElement>;
  label: string;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  searchCaseSensitive: boolean;
  onCaseSensitiveChange: (value: boolean) => void;
  searchRegex: boolean;
  onRegexChange: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <div role="search" className="relative min-w-0 flex-[1_1_11rem]">
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        ref={inputRef}
        type="search"
        aria-label={label}
        placeholder={label}
        value={searchQuery}
        onChange={(event) => onSearchChange(event.target.value)}
        className="h-8 w-full pl-8 pr-9"
      />
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="icon-xs"
            variant={searchCaseSensitive || searchRegex ? 'secondary' : 'ghost'}
            className="absolute right-1 top-1/2 -translate-y-1/2"
            aria-label={t('clipboardWorkspace.searchOptions')}
            title={t('clipboardWorkspace.searchOptions')}
          >
            <Ellipsis aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuCheckboxItem
            checked={searchCaseSensitive}
            onCheckedChange={onCaseSensitiveChange}
          >
            {t('search.matchCase')}
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem checked={searchRegex} onCheckedChange={onRegexChange}>
            {t('search.regex')}
          </DropdownMenuCheckboxItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
