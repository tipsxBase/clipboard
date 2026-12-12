import { useRef, useState } from 'react';
import { Bookmark, Box, Briefcase, Folder, Heart, Home, Palette, Star, Tag } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import type { Collection } from '@/types';

const icons = {
  folder: Folder,
  star: Star,
  heart: Heart,
  bookmark: Bookmark,
  tag: Tag,
  box: Box,
  briefcase: Briefcase,
  home: Home,
};
const colors = [
  '',
  '#ef4444',
  '#f97316',
  '#22c55e',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
  '#14b8a6',
  '#6366f1',
];

export function CollectionIcon({ collection }: { collection: Collection }) {
  const Icon = icons[collection.icon as keyof typeof icons] ?? Folder;
  return <Icon aria-hidden="true" style={{ color: collection.color || undefined }} />;
}

export function CollectionEditorDialog({
  collection,
  onClose,
  onSave,
}: {
  collection: Collection | null;
  onClose: () => void;
  onSave: (name: string, icon: string, color: string) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(collection?.name ?? '');
  const [icon, setIcon] = useState(collection?.icon || 'folder');
  const [color, setColor] = useState(collection?.color ?? '');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending.current) onClose();
      }}
    >
      <DialogContent className={collection ? 'w-sm' : 'w-xs'}>
        <DialogHeader>
          <DialogTitle>
            {t(collection ? 'collections.editCollection' : 'clipboardWorkspace.newCollection')}
          </DialogTitle>
          <DialogDescription>
            {t('clipboardWorkspace.collectionEditorDescription')}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={async (event) => {
            event.preventDefault();
            if (pending.current || !name.trim()) return;
            pending.current = true;
            setSaving(true);
            setFailed(false);
            try {
              if (await onSave(name.trim(), icon, color)) onClose();
              else setFailed(true);
            } catch {
              setFailed(true);
            } finally {
              pending.current = false;
              setSaving(false);
            }
          }}
        >
          <Label htmlFor="clipboard-collection-name">
            {t('clipboardWorkspace.collectionName')}
          </Label>
          <Input
            id="clipboard-collection-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            readOnly={saving}
          />
          {collection && (
            <>
              <div className="space-y-1.5">
                <div className="text-xs text-muted-foreground">{t('collections.selectIcon')}</div>
                <div className="flex flex-wrap gap-1">
                  {Object.entries(icons).map(([id, Icon]) => (
                    <Button
                      type="button"
                      key={id}
                      size="icon-sm"
                      variant={icon === id ? 'secondary' : 'ghost'}
                      aria-pressed={icon === id}
                      aria-label={t(`clipboardWorkspace.collectionIcons.${id}`)}
                      disabled={saving}
                      onClick={() => setIcon(id)}
                    >
                      <Icon aria-hidden="true" />
                    </Button>
                  ))}
                </div>
              </div>
              <div className="space-y-1.5">
                <div className="text-xs text-muted-foreground">{t('collections.selectColor')}</div>
                <div className="flex flex-wrap gap-1">
                  {colors.map((value) => (
                    <Button
                      type="button"
                      key={value}
                      size="icon-sm"
                      variant="outline"
                      aria-label={value || t('knowledge.colorDefault')}
                      aria-pressed={color === value}
                      disabled={saving}
                      className={cn(color === value && 'ring-2 ring-ring')}
                      onClick={() => setColor(value)}
                    >
                      {value ? (
                        <span
                          aria-hidden="true"
                          className="size-3 rounded-full"
                          style={{ backgroundColor: value }}
                        />
                      ) : (
                        <Palette aria-hidden="true" />
                      )}
                    </Button>
                  ))}
                </div>
              </div>
            </>
          )}
          {failed && (
            <p role="alert" className="text-sm text-destructive">
              {t(collection ? 'collections.updateFailed' : 'collections.createFailed')}
            </p>
          )}
          <DialogFooter className="flex-row flex-wrap justify-end py-3">
            <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>
              {t('settings.cancel')}
            </Button>
            <Button type="submit" disabled={!name.trim() || saving}>
              {t('settings.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
