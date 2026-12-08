import {
  Code,
  Eye,
  Files,
  FileText,
  Globe,
  Image,
  Lock,
  Mail,
  MoreHorizontal,
  Phone,
  Pin,
  PinOff,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { convertFileSrc } from '@tauri-apps/api/core';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useTimeAgo } from '@/hooks/useTimeAgo';
import type { ClipboardItem } from '@/types';

export function popupFiles(content: string): string[] {
  try {
    const value: unknown = JSON.parse(content);
    return Array.isArray(value)
      ? value.filter((path): path is string => typeof path === 'string')
      : [];
  } catch {
    return [];
  }
}

export function popupFileName(path: string) {
  return path.split(/[/\\]/).pop() || path;
}

const textKinds = { url: Globe, email: Mail, code: Code, phone: Phone };

function Thumbnail({ content }: { content: string }) {
  // The type icon remains visible if a historical file is no longer available.
  const src = /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(content)
    ? convertFileSrc(content)
    : `data:image/png;base64,${content}`;
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      className="absolute inset-0 size-full object-cover"
      onError={(event) => {
        event.currentTarget.hidden = true;
      }}
    />
  );
}

export function PopupResult({
  item,
  index,
  active,
  compact,
  modifier,
  onSelect,
  onCopy,
  onPreview,
  onPin,
}: {
  item: ClipboardItem;
  index: number;
  active: boolean;
  compact: boolean;
  modifier: string;
  onSelect: () => void;
  onCopy: () => void;
  onPreview: () => void;
  onPin: () => void;
}) {
  const { t } = useTranslation();
  const { formatTimeAgo } = useTimeAgo();
  const sensitive = !!item.is_sensitive;
  const files = item.kind === 'file' && !sensitive ? popupFiles(item.content) : [];
  const Icon = sensitive
    ? Lock
    : item.kind === 'image'
      ? Image
      : item.kind === 'file'
        ? Files
        : (textKinds[item.data_type as keyof typeof textKinds] ?? FileText);
  const summary =
    item.kind === 'image'
      ? t('filters.image')
      : item.kind === 'file'
        ? files.length === 1
          ? popupFileName(files[0])
          : files.length
            ? t('clipboardPopup.files', { count: files.length })
            : t('filters.file')
        : item.content.slice(0, 280).replace(/\s+/g, ' ').trim() || t('filters.text');
  const primary = sensitive ? t('clipboardPopup.hiddenItem') : item.note?.trim() || summary;
  const secondary = sensitive
    ? undefined
    : item.note?.trim()
      ? summary
      : item.kind === 'file' && files.length > 1
        ? files.slice(0, 3).map(popupFileName).join(', ')
        : item.source_app && item.source_app !== 'unknown'
          ? item.source_app
          : undefined;
  const pinLabel = t(item.is_pinned ? 'actions.unpin' : 'actions.pin');

  return (
    <div data-popup-result={index} data-active={active} className="popup-result group">
      <button
        type="button"
        className={`popup-result-copy ${compact ? 'popup-result-compact' : ''}`}
        aria-current={active || undefined}
        onFocus={onSelect}
        onClick={onCopy}
        onKeyDown={(event) => {
          if (
            event.key !== ' ' ||
            event.nativeEvent.isComposing ||
            event.nativeEvent.keyCode === 229
          )
            return;
          event.preventDefault();
          if (!event.repeat) onPreview();
        }}
      >
        <span className="popup-result-icon" aria-hidden="true">
          <Icon className="size-4" />
          {item.kind === 'image' && !sensitive && item.content && (
            <Thumbnail content={item.content} />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium leading-5">{primary}</span>
          {secondary && !compact && (
            <span className="block truncate text-xs text-muted-foreground">{secondary}</span>
          )}
        </span>
        {item.is_pinned && (
          <Pin
            className="size-3.5 shrink-0 text-primary"
            aria-label={t('actions.unpin')}
            role="img"
          />
        )}
      </button>
      <div className="popup-result-end">
        <span className="popup-result-meta" aria-hidden="true">
          <span className="max-w-20 truncate">{formatTimeAgo(item.timestamp)}</span>
          {index < 9 && (
            <kbd className="popup-kbd">
              {modifier}
              {index + 1}
            </kbd>
          )}
        </span>
        <div className="popup-result-actions">
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={t('actions.preview')}
            title={t('actions.preview')}
            onClick={onPreview}
          >
            <Eye aria-hidden="true" />
          </Button>
          {item.id != null && (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('clipboardPopup.itemActions')}
                  title={t('clipboardPopup.itemActions')}
                >
                  <MoreHorizontal aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="motion-reduce:animate-none">
                <DropdownMenuItem onSelect={onPin} className="gap-2">
                  {item.is_pinned ? (
                    <PinOff className="size-4" aria-hidden="true" />
                  ) : (
                    <Pin className="size-4" aria-hidden="true" />
                  )}
                  {pinLabel}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
    </div>
  );
}
