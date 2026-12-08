import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ChevronDown, ClipboardList, Folder, Search, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { useClipboard } from '@/hooks/useClipboard';
import { useSettings } from '@/hooks/useSettings';
import { useToast } from '@/hooks/useToast';
import { isMac } from '@/lib/is';
import type { ClipboardItem } from '@/types';
import { PopupPreview } from './PopupPreview';
import { PopupResult } from './PopupResults';
import './popup-window.css';

const dismissPopup = () => invoke('dismiss_clipboard_popup');

export function PopupWindow() {
  const { t } = useTranslation();
  const { toastMessage, clearToast } = useToast();
  const {
    searchQuery,
    setSearchQuery,
    filteredHistory,
    selectedIndex,
    setSelectedIndex,
    previewItem,
    setPreviewItem,
    hasMore,
    isLoading,
    loadHistory,
    loadMore,
    setupClipboardListeners,
    loadCollections,
    togglePin,
    ocrImage,
    collections,
    openHistoryView,
    currentCollectionView,
    activeCollectionId,
    openAllCollectionsView,
    openCollectionView,
  } = useClipboard('popup');
  const { config, loadConfig, setupConfigListeners } = useSettings();
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const session = useRef({ generation: 0 });
  const inFlight = useRef(false);
  const [copying, setCopying] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const modifier = isMac() ? '⌘' : 'Ctrl+';
  const previewShortcut = isMac() ? '⌥↵' : 'Alt+↵';
  const active = filteredHistory[selectedIndex];

  const scope =
    currentCollectionView === 'all_collections'
      ? 'collections'
      : currentCollectionView === 'collection_detail' && activeCollectionId != null
        ? String(activeCollectionId)
        : 'history';
  const scopeLabel =
    scope === 'history'
      ? t('collections.allHistory')
      : (collections.find((collection) => String(collection.id) === scope)?.name ??
        t('collections.allCollections'));

  const refresh = useEffectEvent(() => {
    void loadCollections();
    void loadHistory(true);
  });
  const invalidatePending = useEffectEvent(() => {
    session.current.generation++;
    setPreviewItem(null);
  });
  const onActivated = useEffectEvent(() => {
    session.current.generation++;
    setCopyError(false);
    clearToast();
    setPreviewItem(null);
    setSelectedIndex(0);
    listRef.current?.scrollTo?.(0, 0);
    searchRef.current?.focus({ preventScroll: true });
    refresh();
  });
  const subscribeToData = useEffectEvent(() => [
    setupClipboardListeners(true, invalidatePending),
    setupConfigListeners(),
  ]);
  const readConfig = useEffectEvent(() => {
    void loadConfig();
  });

  useEffect(() => {
    let mounted = true;
    const lifetime = session.current;
    const unlisteners: Array<() => void> = [];
    const subscribe = (pending: Promise<() => void>) =>
      pending
        .then((unlisten) => {
          if (mounted) unlisteners.push(unlisten);
          else unlisten();
        })
        .catch(console.error);
    searchRef.current?.focus({ preventScroll: true });
    readConfig();
    void Promise.all([
      ...subscribeToData().map(subscribe),
      subscribe(getCurrentWindow().listen('tauri://focus', onActivated)),
      subscribe(getCurrentWindow().listen('tauri://blur', invalidatePending)),
    ]).then(() => {
      if (mounted) refresh();
    });
    return () => {
      mounted = false;
      lifetime.generation++;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, []);

  function changeSearch(query: string) {
    session.current.generation++;
    setCopyError(false);
    setPreviewItem(null);
    listRef.current?.scrollTo?.(0, 0);
    setSearchQuery(query);
  }

  function changeScope(value: string) {
    session.current.generation++;
    setCopyError(false);
    setPreviewItem(null);
    listRef.current?.scrollTo?.(0, 0);
    if (value === 'history') openHistoryView();
    else if (value === 'collections') openAllCollectionsView();
    else openCollectionView(Number(value));
  }

  function closePreview() {
    session.current.generation++;
    setPreviewItem(null);
    (
      listRef.current?.querySelector<HTMLButtonElement>('[aria-current="true"]') ??
      searchRef.current
    )?.focus({ preventScroll: true });
  }

  function closeWindow() {
    session.current.generation++;
    setPreviewItem(null);
    void dismissPopup().catch(console.error);
  }

  async function copy(item: ClipboardItem) {
    if (inFlight.current) return;
    inFlight.current = true;
    setCopying(true);
    setCopyError(false);
    const activation = session.current.generation;
    try {
      // Rows are display snapshots. Never copy a cached record after it was removed.
      const stored =
        item.id == null
          ? item
          : await invoke<ClipboardItem | null>('get_item_by_id', { id: item.id });
      if (!stored) throw new Error('Clipboard item no longer exists');
      if (activation !== session.current.generation) return;
      await invoke('set_clipboard_item', {
        id: stored.id ?? null,
        kind: stored.kind,
        content: stored.content,
        htmlContent: stored.html_content ?? null,
        screenshotId: stored.screenshot_id ?? null,
      });
      if (activation === session.current.generation) await dismissPopup();
    } catch {
      if (activation === session.current.generation) setCopyError(true);
    } finally {
      inFlight.current = false;
      setCopying(false);
    }
  }

  function handleKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229
    )
      return;
    const target = event.target;
    if (!(target instanceof HTMLElement) || target.closest('[role="menu"]')) return;
    const inSearch = target === searchRef.current;
    const inPreview = !!target.closest('[data-popup-preview]');
    const inResults = !!listRef.current?.contains(target);
    const command = event.metaKey || event.ctrlKey;

    if (event.altKey) {
      if (
        event.key === 'Enter' &&
        !command &&
        !event.shiftKey &&
        (inSearch || inResults) &&
        active
      ) {
        event.preventDefault();
        if (!event.repeat) setPreviewItem(active);
      }
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      if (previewItem) closePreview();
      else if (searchQuery) {
        changeSearch('');
        searchRef.current?.focus();
      } else closeWindow();
      return;
    }
    if (command && !event.shiftKey && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      searchRef.current?.focus();
      return;
    }
    if ((!inSearch && !inResults) || inPreview || event.shiftKey) return;

    if (command && /^[1-9]$/.test(event.key)) {
      event.preventDefault();
      const item = filteredHistory[Number(event.key) - 1];
      if (!event.repeat && item) void copy(item);
      return;
    }
    if (command || !active) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = Math.max(
        0,
        Math.min(filteredHistory.length - 1, selectedIndex + (event.key === 'ArrowDown' ? 1 : -1))
      );
      setSelectedIndex(next);
      const row = listRef.current?.querySelector<HTMLElement>(`[data-popup-result="${next}"]`);
      if (!inSearch && target.closest('[data-popup-result]'))
        row?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
      row?.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    if (event.repeat || target.closest('button')) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      void copy(active);
    } else if (event.key === ' ' && !inSearch) {
      event.preventDefault();
      setPreviewItem(active);
    }
  }

  return (
    <div className="app-shell popup-panel" onKeyDown={handleKeys}>
      <header className="popup-searchbar">
        <div className="relative min-w-0 flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            ref={searchRef}
            type="search"
            value={searchQuery}
            onChange={(event) => changeSearch(event.target.value)}
            className="popup-search-input"
            aria-label={t('searchPlaceholder')}
            aria-controls="popup-content"
            placeholder={t('searchPlaceholder')}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="popup-scope"
              aria-label={`${t('clipboardPopup.scope')}: ${scopeLabel}`}
              title={scopeLabel}
            >
              <Folder aria-hidden="true" />
              <span className="truncate">{scopeLabel}</span>
              <ChevronDown aria-hidden="true" className="size-3" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="max-h-[65vh] overflow-auto motion-reduce:animate-none"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              searchRef.current?.focus({ preventScroll: true });
            }}
          >
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              {t('clipboardPopup.scope')}
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup value={scope} onValueChange={changeScope}>
              <DropdownMenuRadioItem value="history">
                {t('collections.allHistory')}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="collections">
                {t('collections.allCollections')}
              </DropdownMenuRadioItem>
              {collections.length > 0 && <DropdownMenuSeparator />}
              {collections.map((collection) => (
                <DropdownMenuRadioItem key={collection.id} value={String(collection.id)}>
                  {collection.name}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={t('actions.close')}
          title={t('actions.close')}
          onClick={closeWindow}
        >
          <X aria-hidden="true" />
        </Button>
      </header>

      <div className="popup-body">
        <div
          id="popup-content"
          role="region"
          ref={listRef}
          tabIndex={0}
          aria-label={scopeLabel}
          aria-busy={isLoading}
          className="popup-results custom-scrollbar"
        >
          {filteredHistory.map((item, index) => (
            <PopupResult
              key={item.id ?? `${item.timestamp}-${index}`}
              item={item}
              index={index}
              active={selectedIndex === index}
              compact={!!config.compact_mode}
              modifier={modifier}
              onSelect={() => setSelectedIndex(index)}
              onCopy={() => void copy(item)}
              onPreview={() => {
                setSelectedIndex(index);
                setPreviewItem(item);
              }}
              onPin={() => void togglePin(index)}
            />
          ))}
          {filteredHistory.length === 0 &&
            (isLoading ? (
              <p role="status" className="popup-empty">
                {t('clipboardPopup.loading')}
              </p>
            ) : (
              <div className="popup-empty">
                {searchQuery ? <Search aria-hidden="true" /> : <ClipboardList aria-hidden="true" />}
                <p className="text-sm font-medium text-foreground">
                  {t(searchQuery ? 'emptyState.noResults' : 'emptyState.title')}
                </p>
                {searchQuery ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      changeSearch('');
                      searchRef.current?.focus();
                    }}
                  >
                    {t('clipboardPopup.clearSearch')}
                  </Button>
                ) : (
                  <p className="text-xs">{t('emptyState.subtitle')}</p>
                )}
              </div>
            ))}
          {filteredHistory.length > 0 && hasMore && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="my-1 w-full text-muted-foreground"
              disabled={isLoading}
              onClick={() => void loadMore()}
            >
              {t(isLoading ? 'clipboardPopup.loading' : 'clipboardPopup.loadMore')}
            </Button>
          )}
        </div>
        {previewItem && (
          <PopupPreview
            key={previewItem.id ?? previewItem.timestamp}
            item={previewItem}
            copying={copying}
            onClose={closePreview}
            onCopy={() => void copy(previewItem)}
            onOcr={(isPreviewOpen) => {
              const generation = session.current.generation;
              return ocrImage(
                previewItem,
                () => isPreviewOpen() && generation === session.current.generation
              );
            }}
            onView={setPreviewItem}
          />
        )}
      </div>

      <footer className="popup-footer">
        {copyError ? (
          <p role="alert" className="text-destructive">
            {t('clipboardPopup.copyFailed')}
          </p>
        ) : toastMessage ? (
          <p role="status" className="truncate">
            {toastMessage}
          </p>
        ) : (
          <>
            <span>
              <kbd className="popup-kbd">↑ ↓</kbd>
              {t('actions.navigate')}
            </span>
            <span>
              <kbd className="popup-kbd">↵</kbd>
              {t('clipboardPopup.copy')}
            </span>
            <span>
              <kbd className="popup-kbd">{previewShortcut}</kbd>
              {t('shortcuts.preview')}
            </span>
            <span className="ml-auto">
              <kbd className="popup-kbd">{modifier}1–9</kbd>
            </span>
          </>
        )}
      </footer>
    </div>
  );
}

export default PopupWindow;
