import { registerStandaloneViews } from '@/features/workspace/StandaloneView';
import { useLocalPlugins } from '@/features/plugins/localStore';
import { pluginStores } from '@/features/plugins/pluginStore';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { X } from 'lucide-react';
import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { Outlet, useMatch, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import type { Contributions } from '@/features/workspace/collection';
import { boardSession, type EditorPlugin } from '@/features/workspace/boardSession';
import { workspace } from '@/features/workspace/registry';
import { WorkspaceRail } from '@/components/WorkspaceRail';
import { PermissionDialog } from '@/components/PermissionDialog';
import { UpdateDialog } from '@/components/UpdateDialog';
import { SettingsDialog } from '@/features/clipboard/components/SettingsDialog';
import { useSettings } from '@/hooks/useSettings';
import { useUpdater } from '@/hooks/useUpdater';
import { mainWindowFrame } from '@/lib/mainWindowFrame';
import { WindowChrome } from './WindowChrome';
import type { WorkspaceOutletContext } from './workspaceContext';
import './workspaceLayout.css';

const KNOWLEDGE_WIDTH_KEY = 'kb-item-list-width';
const clampSidebarWidth = (width: number) => Math.max(200, Math.min(400, width));

function useEditorPlugin(plugin: EditorPlugin) {
  const { i18n } = useTranslation();
  const enabled = pluginStores[plugin]((state) => state.status === 'enabled');
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let handle: ReturnType<typeof workspace.register> | undefined;
    void invoke<Contributions>('plugin_contributions', { plugin })
      .then(({ activity, view }) => {
        if (disposed) return;
        const title = activity?.title;
        handle = workspace.register({
          installation: `clipo.${plugin}`,
          view: 'board',
          title: title ?? i18n.t('plugins.' + plugin),
          activity: activity && title ? { ...activity, title } : undefined,
          create: () =>
            boardSession(
              i18n.t('workspace.failed'),
              i18n.t('plugins.retry'),
              view.type === 'collection',
              plugin
            ),
        });
      })
      .catch(() => {
        if (!disposed) pluginStores[plugin].setState({ error: true });
      });
    return () => {
      disposed = true;
      handle?.unregister();
    };
  }, [enabled, i18n, plugin]);
}

export function RootLayout() {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const { pathname } = useLocation();
  const extension = useMatch('/extensions/:instanceId?');
  const isExtension = Boolean(extension);
  const activeExtension = useStore(workspace.store, (state) =>
    state.entries.find((entry) => entry.id === extension?.params.instanceId)
  );
  const isKnowledgeTrash = Boolean(useMatch('/knowledge/trash'));
  const hasSidebar = !isKnowledgeTrash && (!isExtension || !!activeExtension?.session?.collection);
  useEffect(() => workspace.rememberModule(pathname), [pathname]);
  const isKnowledge = Boolean(useMatch('/knowledge/*'));
  const isChat = Boolean(useMatch('/chat/*'));
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const stored = Number(
      localStorage.getItem(KNOWLEDGE_WIDTH_KEY) ?? localStorage.getItem('kb-left-panel-width')
    );
    return Number.isFinite(stored) && stored > 0 ? clampSidebarWidth(stored) : 280;
  });
  const [showPermissionDialog, setShowPermissionDialog] = useState(false);
  const [screenshotError, setScreenshotError] = useState<string | null>(null);
  const { t } = useTranslation();

  useEffect(() => {
    void useLocalPlugins.getState().refreshMarket(true);
    void useLocalPlugins.getState().update();
    for (const store of Object.values(pluginStores)) void store.getState().refresh();
  }, []);

  useEffect(registerStandaloneViews, []);
  useEditorPlugin('canvas');
  useEditorPlugin('drawio');

  const settings = useSettings();
  const updater = useUpdater();
  const { loadConfig, setupConfigListeners } = settings;

  const resizeSidebar = useCallback((delta: number) => {
    setSidebarWidth((previous) => {
      const next = clampSidebarWidth(previous + delta);
      localStorage.setItem(KNOWLEDGE_WIDTH_KEY, String(next));
      return next;
    });
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void loadConfig();
    setupConfigListeners()
      .then((cleanup) => {
        if (disposed) cleanup();
        else unlisten = cleanup;
      })
      .catch(console.error);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [loadConfig, setupConfigListeners]);

  // Check permission on mount (macOS)
  useEffect(() => {
    const checkPermission = async () => {
      const isMacOS = navigator.platform.toLowerCase().includes('mac');
      if (isMacOS) {
        const hasPermission = localStorage.getItem('screen_recording_permission_acknowledged');
        if (!hasPermission) {
          try {
            const permitted = await invoke<boolean>('check_screen_recording_permission');
            if (!permitted) {
              setShowPermissionDialog(true);
            }
          } catch (error) {
            console.error('Permission check failed:', error);
          }
        }
      }
    };
    checkPermission();
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen<string>('screenshot-error', (event) => {
      setScreenshotError(event.payload);
    })
      .then((cleanup) => {
        unlisten = cleanup;
      })
      .catch(console.error);

    return () => unlisten?.();
  }, []);

  return (
    <div
      className="clipo-workspace relative flex h-screen overflow-hidden bg-background"
      data-module={
        isExtension ? 'extensions' : isChat ? 'chat' : isKnowledge ? 'knowledge' : 'clipboard'
      }
      data-sidebar={sidebarCollapsed || !hasSidebar ? 'collapsed' : 'expanded'}
      data-board-blocked={
        settings.showSettings || updater.showUpdateDialog || Boolean(screenshotError)
      }
      data-window-frame={mainWindowFrame()}
      onDrop={(event) => {
        // A file dropped outside a drop target must not navigate the WebView away from Clipo.
        if (event.dataTransfer.types.includes('Files')) event.preventDefault();
      }}
      style={{ '--workspace-sidebar-preferred-width': `${sidebarWidth}px` } as CSSProperties}
    >
      <WindowChrome
        sidebarCollapsed={sidebarCollapsed || !hasSidebar}
        hasSidebar={hasSidebar}
        onToggleSidebar={() => setSidebarCollapsed((collapsed) => !collapsed)}
        workspaceLabel={
          activeExtension?.activity?.title ??
          t(
            isExtension
              ? 'workspace.title'
              : isChat
                ? 'chat.workspace'
                : isKnowledge
                  ? isKnowledgeTrash
                    ? 'knowledge.trash'
                    : 'knowledge.tabKnowledge'
                  : 'knowledge.tabClipboard'
          )
        }
      />

      <WorkspaceRail onOpenSettings={settings.openSettings} />
      <main className="min-w-0 flex-1 overflow-hidden">
        <Outlet
          context={
            {
              settings,
              sidebarCollapsed,
              resizeSidebar,
              updater,
            } satisfies WorkspaceOutletContext
          }
        />
      </main>

      <UpdateDialog
        open={updater.showUpdateDialog}
        updateInfo={updater.updateInfo}
        downloadProgress={updater.downloadProgress}
        downloadedBytes={updater.downloadedBytes}
        totalBytes={updater.totalBytes}
        isDownloading={updater.isDownloading}
        isInstalling={updater.isInstalling}
        updateError={updater.updateError}
        isReadyToRestart={updater.isReadyToRestart}
        onClose={updater.closeDialog}
        onDownload={updater.downloadAndInstall}
        onRestart={updater.restartApp}
      />

      {screenshotError && (
        <div className="fixed bottom-5 left-1/2 z-[100] flex max-w-[min(680px,calc(100vw-32px))] -translate-x-1/2 items-start gap-3 rounded-lg bg-red-600 px-4 py-3 text-sm text-white shadow-2xl">
          <div className="min-w-0 flex-1">
            <div className="font-medium">{t('screenshot.captureFailed')}</div>
            <div className="mt-0.5 break-words text-white/90">{screenshotError}</div>
          </div>
          <button
            type="button"
            className="rounded p-0.5 text-white/80 hover:bg-white/15 hover:text-white"
            aria-label="Close"
            onClick={() => setScreenshotError(null)}
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* Permission Dialog */}
      {showPermissionDialog && <PermissionDialog />}

      {/* Settings Dialog */}
      <SettingsDialog
        open={settings.showSettings}
        onOpenChange={settings.setShowSettings}
        config={settings.config}
        tempShortcut={settings.tempShortcut}
        tempScreenshotShortcut={settings.tempScreenshotShortcut}
        tempMaxSize={settings.tempMaxSize}
        tempKnowledgeTrashRetentionDays={settings.tempKnowledgeTrashRetentionDays}
        tempLanguage={settings.tempLanguage}
        tempTheme={settings.tempTheme}
        tempCompactMode={settings.tempCompactMode}
        tempClearPinnedOnClear={settings.tempClearPinnedOnClear}
        tempClearCollectedOnClear={settings.tempClearCollectedOnClear}
        tempScreenshotFormat={settings.tempScreenshotFormat}
        tempScreenshotQuality={settings.tempScreenshotQuality}
        tempScreenshotSaveAction={settings.tempScreenshotSaveAction}
        isRecording={settings.isRecording}
        isRecordingScreenshotShortcut={settings.isRecordingScreenshotShortcut}
        isAutoStart={settings.isAutoStart}
        onSetTempShortcut={settings.setTempShortcut}
        onSetTempScreenshotShortcut={settings.setTempScreenshotShortcut}
        onSetTempMaxSize={settings.setTempMaxSize}
        onSetTempKnowledgeTrashRetentionDays={settings.setTempKnowledgeTrashRetentionDays}
        onSetTempLanguage={settings.setTempLanguage}
        onSetTempTheme={settings.setTempTheme}
        onSetTempCompactMode={settings.setTempCompactMode}
        onSetTempClearPinnedOnClear={settings.setTempClearPinnedOnClear}
        onSetTempClearCollectedOnClear={settings.setTempClearCollectedOnClear}
        onSetTempScreenshotFormat={settings.setTempScreenshotFormat}
        onSetTempScreenshotQuality={settings.setTempScreenshotQuality}
        onSetTempScreenshotSaveAction={settings.setTempScreenshotSaveAction}
        tempApiKey={settings.tempApiKey}
        tempAiModel={settings.tempAiModel}
        tempProvider={settings.tempProvider}
        tempBaseUrl={settings.tempBaseUrl}
        onSetTempApiKey={settings.setTempApiKey}
        onSetTempAiModel={settings.setTempAiModel}
        onSetTempProvider={settings.setTempProvider}
        onSetTempBaseUrl={settings.setTempBaseUrl}
        onStartRecordingShortcut={settings.startRecordingShortcut}
        onStartRecordingScreenshotShortcut={settings.startRecordingScreenshotShortcut}
        onStopRecordingShortcut={settings.stopRecordingShortcut}
        onStopRecordingScreenshotShortcut={settings.stopRecordingScreenshotShortcut}
        onToggleAutoStart={settings.toggleAutoStart}
        onSaveConfig={settings.saveConfig}
        onLoadConfig={settings.loadConfig}
      />
    </div>
  );
}
