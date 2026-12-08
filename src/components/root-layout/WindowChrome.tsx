import { useEffect, useLayoutEffect, useState, type CSSProperties } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useLocation, useNavigate, useNavigation, useNavigationType } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeft,
  ArrowRight,
  Copy,
  Minus,
  PanelLeftClose,
  PanelLeftOpen,
  Square,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { mainWindowFrame } from '@/lib/mainWindowFrame';

function useHistoryDirections() {
  const { key } = useLocation();
  const action = useNavigationType();
  const [history, setHistory] = useState(() => ({ keys: [key], index: 0 }));

  useLayoutEffect(() => {
    setHistory((current) => {
      if (current.keys[current.index] === key) return current;
      if (action === 'PUSH') {
        return {
          keys: [...current.keys.slice(0, current.index + 1), key],
          index: current.index + 1,
        };
      }
      if (action === 'REPLACE') {
        const keys = [...current.keys];
        keys[current.index] = key;
        return { keys, index: current.index };
      }
      // The memory router emits the existing entry key when moving back or forward.
      const index = current.keys.indexOf(key);
      return index < 0 ? { keys: [key], index: 0 } : { keys: current.keys, index };
    });
  }, [action, key]);

  return { back: history.index > 0, forward: history.index < history.keys.length - 1 };
}

export function WindowChrome({
  sidebarCollapsed,
  hasSidebar = true,
  onToggleSidebar,
  workspaceLabel,
}: {
  sidebarCollapsed: boolean;
  hasSidebar?: boolean;
  onToggleSidebar: () => void;
  workspaceLabel: string;
}) {
  const { t } = useTranslation();
  const frame = mainWindowFrame();
  const [maximized, setMaximized] = useState(false);
  const [nativeCenter, setNativeCenter] = useState<number | null>(null);
  const navigate = useNavigate();
  const busy = useNavigation().state !== 'idle';
  const history = useHistoryDirections();

  useEffect(() => {
    // Native title bars already track this state. In particular, probing zoom state
    // from a resize listener on macOS can cause a resize feedback loop.
    if (frame !== 'custom') return;
    const win = getCurrentWindow();
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const update = () =>
      win
        .isMaximized()
        .then((value) => {
          if (!disposed) setMaximized(value);
        })
        .catch(console.error);
    void update();
    win
      .onResized(update)
      .then((cleanup) => {
        if (disposed) cleanup();
        else unlisten = cleanup;
      })
      .catch(console.error);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [frame]);

  useEffect(() => {
    if (frame !== 'mac-overlay') return;
    const window = getCurrentWindow();
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sequence = 0;
    const refresh = () => {
      clearTimeout(timer);
      const request = ++sequence;
      timer = setTimeout(() => {
        if (disposed) return;
        invoke<number | null>('main_window_controls_center')
          .then((center) => {
            if (!disposed && request === sequence) setNativeCenter(center);
          })
          .catch(console.error);
      }, 50);
    };
    refresh();
    // Debounce geometry reads as AppKit completes a resize or fullscreen transition.
    const subscription = window.onResized(refresh);
    return () => {
      disposed = true;
      clearTimeout(timer);
      void subscription.then((dispose) => dispose()).catch(console.error);
    };
  }, [frame]);

  const toggleMaximize = (): void => {
    void getCurrentWindow().toggleMaximize().catch(console.error);
  };
  const close = {
    label: t('actions.close'),
    icon: X,
    run: (): void => {
      void getCurrentWindow().close().catch(console.error);
    },
  };
  const minimize = {
    label: t('actions.minimize'),
    icon: Minus,
    run: (): void => {
      void getCurrentWindow().minimize().catch(console.error);
    },
  };
  const maximize = {
    label: t(maximized ? 'actions.restore' : 'actions.maximize'),
    icon: maximized ? Copy : Square,
    run: toggleMaximize,
  };
  const collapseLabel = t(
    sidebarCollapsed ? 'knowledge.expandSidebar' : 'knowledge.collapseSidebar'
  );
  const SidebarIcon = sidebarCollapsed ? PanelLeftOpen : PanelLeftClose;
  const backLabel = t('actions.goBack');
  const forwardLabel = t('actions.goForward');
  const dragRegion = (
    <div aria-hidden="true" className="workspace-window-drag" data-tauri-drag-region />
  );

  return (
    <>
      <header
        className="workspace-window-controls select-none text-muted-foreground"
        data-sidebar={sidebarCollapsed ? 'collapsed' : 'expanded'}
        style={
          nativeCenter === null
            ? undefined
            : ({ '--workspace-native-control-center': `${nativeCenter}px` } as CSSProperties)
        }
      >
        {/* AppKit draws the three window buttons over this space. */}
        {frame === 'mac-overlay' && <div aria-hidden="true" className="w-20 shrink-0" />}

        {hasSidebar && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="pointer-events-auto aria-expanded:bg-transparent"
            title={collapseLabel}
            aria-label={collapseLabel}
            aria-expanded={!sidebarCollapsed}
            aria-controls="workspace-sidebar"
            onClick={onToggleSidebar}
          >
            <SidebarIcon aria-hidden="true" />
          </Button>
        )}
        {!sidebarCollapsed && dragRegion}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="pointer-events-auto"
          title={backLabel}
          aria-label={backLabel}
          disabled={busy || !history.back}
          onClick={() => void navigate(-1)}
        >
          <ArrowLeft aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="pointer-events-auto"
          title={forwardLabel}
          aria-label={forwardLabel}
          disabled={busy || !history.forward}
          onClick={() => void navigate(1)}
        >
          <ArrowRight aria-hidden="true" />
        </Button>

        {sidebarCollapsed && (
          <>
            <span className="truncate pl-1 text-sm font-semibold text-foreground">
              {workspaceLabel}
            </span>
            {dragRegion}
          </>
        )}
      </header>

      {frame === 'custom' && (
        <div className="absolute right-2 top-0 z-40 flex h-10 items-center gap-1 text-muted-foreground">
          {[minimize, maximize, close].map(({ label, icon: Icon, run }, index) => (
            <Button
              key={index}
              type="button"
              variant="ghost"
              size="icon-sm"
              title={label}
              aria-label={label}
              onClick={run}
              className={index === 2 ? 'hover:bg-destructive hover:text-white' : undefined}
            >
              <Icon aria-hidden="true" />
            </Button>
          ))}
        </div>
      )}
    </>
  );
}
