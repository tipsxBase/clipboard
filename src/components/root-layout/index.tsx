import { pluginStores } from '@/features/plugins/pluginStore';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { X } from 'lucide-react';
import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { Outlet, useMatch } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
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
const clampKnowledgeWidth = (width: number) => Math.max(200, Math.min(400, width));

export function RootLayout() {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const isKnowledge = Boolean(useMatch('/knowledge/*'));
  const isKnowledgeTrash = Boolean(useMatch('/knowledge/trash'));
  const isChat = Boolean(useMatch('/chat/*'));
  const [knowledgeSidebarWidth, setKnowledgeSidebarWidth] = useState(() => {
    const stored = Number(
      localStorage.getItem(KNOWLEDGE_WIDTH_KEY) ?? localStorage.getItem('kb-left-panel-width')
    );
    return Number.isFinite(stored) && stored > 0 ? clampKnowledgeWidth(stored) : 280;
  });
  const [showPermissionDialog, setShowPermissionDialog] = useState(false);
  const [screenshotError, setScreenshotError] = useState<string | null>(null);
  const { t } = useTranslation();

  useEffect(() => {
    for (const store of Object.values(pluginStores)) void store.getState().refresh();
  }, []);

  const settings = useSettings();
  const updater = useUpdater();
  const { loadConfig, setupConfigListeners } = settings;

  const resizeKnowledgeSidebar = useCallback((delta: number) => {
    setKnowledgeSidebarWidth((previous) => {
      const next = clampKnowledgeWidth(previous + delta);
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
      data-module={isChat ? 'chat' : isKnowledge ? 'knowledge' : 'clipboard'}
      data-sidebar={sidebarCollapsed || isKnowledgeTrash ? 'collapsed' : 'expanded'}
      data-window-frame={mainWindowFrame()}
      onDrop={(event) => {
        // A file dropped outside a drop target must not navigate the WebView away from Clipo.
        if (event.dataTransfer.types.includes('Files')) event.preventDefault();
      }}
      style={
        { '--knowledge-sidebar-preferred-width': `${knowledgeSidebarWidth}px` } as CSSProperties
      }
    >
      <WindowChrome
        sidebarCollapsed={sidebarCollapsed || isKnowledgeTrash}
        hasSidebar={!isKnowledgeTrash}
        onToggleSidebar={() => setSidebarCollapsed((collapsed) => !collapsed)}
        workspaceLabel={t(
          isChat
            ? 'chat.workspace'
            : isKnowledge
              ? isKnowledgeTrash
                ? 'knowledge.trash'
                : 'knowledge.tabKnowledge'
              : 'knowledge.tabClipboard'
        )}
      />

      <WorkspaceRail onOpenSettings={settings.openSettings} />
      <main className="min-w-0 flex-1 overflow-hidden">
        <Outlet
          context={
            {
              settings,
              sidebarCollapsed,
              resizeKnowledgeSidebar,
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
