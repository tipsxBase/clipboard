import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ArrowDownLeft, Files, Image, ScanText, X } from 'lucide-react';
import DOMPurify from 'dompurify';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { LocalImage } from '@/components/LocalImage';
import { useTimeAgo } from '@/hooks/useTimeAgo';
import type { ClipboardItem } from '@/types';
import { popupFiles } from './PopupResults';

export function PopupPreview({
  item,
  copying,
  onClose,
  onCopy,
  onOcr,
  onView,
}: {
  item: ClipboardItem;
  copying: boolean;
  onClose: () => void;
  onCopy: () => void;
  onOcr: (isPreviewOpen: () => boolean) => Promise<void>;
  onView: (item: ClipboardItem) => void;
}) {
  const { t } = useTranslation();
  const { formatTimeAgo } = useTimeAgo();
  const [html, setHtml] = useState(false);
  const [readingImage, setReadingImage] = useState(false);
  const [sourceError, setSourceError] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    headingRef.current?.focus({ preventScroll: true });
    return () => {
      mounted.current = false;
    };
  }, []);

  async function openSource() {
    if (!item.screenshot_id) return;
    setSourceError(false);
    try {
      const screenshot = await invoke<ClipboardItem | null>('get_item_by_id', {
        id: item.screenshot_id,
      });
      if (!mounted.current) return;
      if (!screenshot || screenshot.kind !== 'image') setSourceError(true);
      else onView(screenshot);
    } catch {
      if (mounted.current) setSourceError(true);
    }
  }

  return (
    <aside
      role="region"
      aria-label={t('shortcuts.preview')}
      data-popup-preview
      className="popup-preview"
    >
      <div className="popup-preview-header">
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="min-w-0 flex-1 truncate text-xs font-semibold focus:outline-none"
        >
          {t('shortcuts.preview')}{' '}
          <span className="ml-1 font-normal text-muted-foreground">
            {formatTimeAgo(item.timestamp)}
          </span>
        </h2>
        {item.kind === 'text' && item.html_content && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-pressed={html}
            onClick={() => setHtml(!html)}
          >
            {html ? t('filters.text') : 'HTML'}
          </Button>
        )}
        {item.kind === 'image' && !item.is_sensitive && (
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            disabled={readingImage}
            aria-label={t('actions.ocr')}
            title={t('actions.ocr')}
            onClick={async () => {
              setReadingImage(true);
              await onOcr(() => mounted.current).finally(() => {
                if (mounted.current) setReadingImage(false);
              });
            }}
          >
            <ScanText aria-hidden="true" />
          </Button>
        )}
        <Button type="button" size="xs" variant="secondary" disabled={copying} onClick={onCopy}>
          <ArrowDownLeft aria-hidden="true" />
          {t('clipboardPopup.copy')}
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={t('clipboardPopup.closePreview')}
          title={t('clipboardPopup.closePreview')}
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      <div
        tabIndex={0}
        role="group"
        aria-label={t('clipboardPopup.previewContent')}
        className="custom-scrollbar min-h-0 overflow-auto px-3 pb-3 select-text focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-ring"
      >
        {item.kind === 'image' ? (
          <LocalImage
            src={item.content}
            alt={t('filters.image')}
            className="mx-auto max-h-48 max-w-full rounded-md object-contain"
          />
        ) : item.kind === 'file' ? (
          <ul className="space-y-1">
            {popupFiles(item.content).map((path, index) => (
              <li key={`${index}:${path}`} className="flex items-start gap-2 text-xs wrap-anywhere">
                <Files
                  aria-hidden="true"
                  className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                />
                {path}
              </li>
            ))}
          </ul>
        ) : html && item.html_content ? (
          <div
            className="popup-preview-html text-sm wrap-anywhere"
            dangerouslySetInnerHTML={{
              __html: DOMPurify.sanitize(item.html_content, {
                ALLOWED_TAGS: [
                  'b',
                  'blockquote',
                  'br',
                  'caption',
                  'code',
                  'dd',
                  'del',
                  'div',
                  'dl',
                  'dt',
                  'em',
                  'h1',
                  'h2',
                  'h3',
                  'h4',
                  'h5',
                  'h6',
                  'hr',
                  'i',
                  'ins',
                  'li',
                  'mark',
                  'ol',
                  'p',
                  'pre',
                  's',
                  'small',
                  'span',
                  'strong',
                  'sub',
                  'sup',
                  'table',
                  'tbody',
                  'td',
                  'tfoot',
                  'th',
                  'thead',
                  'tr',
                  'u',
                  'ul',
                ],
                ALLOWED_ATTR: ['colspan', 'dir', 'lang', 'rowspan', 'scope', 'start'],
                ALLOW_ARIA_ATTR: false,
                ALLOW_DATA_ATTR: false,
              }),
            }}
          />
        ) : (
          <pre className="font-mono text-xs whitespace-pre-wrap wrap-anywhere">{item.content}</pre>
        )}
        {item.screenshot_id && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="mt-1"
            onClick={() => void openSource()}
          >
            <Image aria-hidden="true" />
            {t('preview.sourceScreenshot')}
          </Button>
        )}
        {sourceError && (
          <p role="alert" className="text-xs text-destructive">
            {t('clipboardPopup.previewUnavailable')}
          </p>
        )}
      </div>
    </aside>
  );
}
