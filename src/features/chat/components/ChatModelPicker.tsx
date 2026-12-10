import { invoke } from '@tauri-apps/api/core';
import { Check, LoaderCircle, Settings2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

interface ChatModel {
  id: string;
  name: string;
  variants: string[];
}

interface ChatModelPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  model?: string;
  variant?: string;
  onChange: (choice: { id: string; variant?: string }) => void;
  onSettings?: () => void;
}

export function ChatModelPicker({ open, ...props }: ChatModelPickerProps) {
  return (
    <Dialog open={open} onOpenChange={props.onOpenChange}>
      {open && <ModelPickerContent {...props} />}
    </Dialog>
  );
}

function ModelPickerContent({
  model,
  variant,
  onChange,
  onOpenChange,
  onSettings,
}: Omit<ChatModelPickerProps, 'open'>) {
  const { t } = useTranslation();
  const group = useId();
  const input = useRef<HTMLInputElement>(null);
  const modelsGroup = useRef<HTMLFieldSetElement>(null);
  const origin = useRef(
    document.activeElement instanceof HTMLElement ? document.activeElement : null
  );
  const openingSettings = useRef(false);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState(model ?? '');
  const [selectedVariant, setSelectedVariant] = useState(variant ?? '');
  const [catalog, setCatalog] = useState<
    { status: 'loading' | 'error' } | { status: 'ready'; models: ChatModel[] }
  >({ status: 'loading' });

  useEffect(() => {
    let active = true;
    void invoke<ChatModel[]>('get_chat_models').then(
      (models) => {
        if (active) setCatalog({ status: 'ready', models });
      },
      () => {
        if (active) setCatalog({ status: 'error' });
      }
    );
    return () => {
      active = false;
    };
  }, []);

  const models = catalog.status === 'ready' ? catalog.models : [];
  const selected =
    models.find(({ id }) => id === selectedId) ??
    models.find(({ id, name }) => id === 'selected' && name === selectedId);
  const terms = search.trim().toLocaleLowerCase().split(/\s+/);
  const matching = models.filter(({ name, id }) =>
    terms.every((term) =>
      `${name} ${id === 'selected' ? '' : id}`.toLocaleLowerCase().includes(term)
    )
  );
  const activeVariant = selected?.variants.includes(selectedVariant) ? selectedVariant : '';

  const choose = (id: string) => {
    setSelectedId(id);
    setSelectedVariant(id === model ? (variant ?? '') : '');
  };
  const close = () => onOpenChange(false);

  return (
    <DialogContent
      aria-describedby={undefined}
      className="sm:max-w-lg"
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        input.current?.focus();
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        if (!openingSettings.current && origin.current?.isConnected) origin.current.focus();
      }}
    >
      <DialogTitle>{t('chat.model')}</DialogTitle>
      <form
        className="grid min-w-0 gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!selected) return;
          onChange({ id: selected.id, variant: activeVariant || undefined });
          close();
        }}
      >
        <Input
          ref={input}
          type="search"
          aria-label={t('chat.modelSearch')}
          placeholder={t('chat.modelSearch')}
          value={search}
          onChange={(event) => setSearch(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Enter' && search.trim()) {
              event.preventDefault();
              if (matching[0]) choose(matching[0].id);
            }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              const radios = modelsGroup.current?.querySelectorAll<HTMLInputElement>('input');
              if (!radios?.length) return;
              event.preventDefault();
              radios[event.key === 'ArrowDown' ? 0 : radios.length - 1].focus();
            }
          }}
        />
        <fieldset
          ref={modelsGroup}
          className="grid max-h-[min(19rem,45dvh)] gap-1 overflow-y-auto p-1"
          aria-busy={catalog.status === 'loading'}
        >
          <legend className="sr-only">{t('chat.model')}</legend>
          {catalog.status === 'loading' && (
            <div role="status" className="flex items-center gap-2 px-2 py-3 text-muted-foreground">
              <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              {t('chat.working')}
            </div>
          )}
          {catalog.status === 'error' && (
            <p role="alert" className="p-2 text-sm text-destructive">
              {t('chat.modelsUnavailable')}
            </p>
          )}
          {catalog.status === 'ready' && !matching.length && (
            <p role="status" className="p-2 text-sm text-muted-foreground">
              {t('chat.noModels')}
            </p>
          )}
          {matching.map((item) => {
            const checked = item.id === selected?.id;
            return (
              <label
                key={item.id}
                className={cn(
                  'relative flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent focus-within:ring-2 focus-within:ring-ring',
                  checked && 'bg-accent text-accent-foreground'
                )}
              >
                <input
                  className="sr-only"
                  type="radio"
                  name={group}
                  value={item.id}
                  checked={checked}
                  onChange={() => choose(item.id)}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{item.name}</span>
                  {item.id !== 'selected' && item.name !== item.id && (
                    <span className="block truncate text-xs text-muted-foreground">{item.id}</span>
                  )}
                </span>
                {checked && <Check className="size-4 shrink-0" aria-hidden="true" />}
              </label>
            );
          })}
        </fieldset>
        {selected && selected.variants.length > 0 && (
          <label className="grid gap-1 text-sm">
            {t('chat.modelVariant')}
            <select
              className="h-8 rounded-md border border-input bg-background px-2 focus-visible:outline-ring"
              value={activeVariant}
              onChange={(event) => setSelectedVariant(event.currentTarget.value)}
            >
              <option value="">{t('chat.modelVariantAuto')}</option>
              {selected.variants.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        <DialogFooter className="items-center">
          {onSettings && (
            <Button
              type="button"
              variant="ghost"
              className="sm:mr-auto"
              onClick={() => {
                openingSettings.current = true;
                close();
                onSettings();
              }}
            >
              <Settings2 aria-hidden="true" />
              {t('settings.title')}
            </Button>
          )}
          <Button type="button" variant="outline" onClick={close}>
            {t('settings.cancel')}
          </Button>
          <Button type="submit" disabled={!selected}>
            {t('settings.save')}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
