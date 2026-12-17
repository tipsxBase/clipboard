import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { disable, enable, isEnabled } from '@tauri-apps/plugin-autostart';
import { useTranslation } from 'react-i18next';
import i18next from '@/i18n/react';
import { useToast } from '@/hooks/useToast';
import {
  DEFAULT_KNOWLEDGE_TRASH_RETENTION_DAYS,
  parseKnowledgeTrashRetentionDays,
} from '@/lib/knowledgeTrashRetention';
import type { AppConfig } from '@/types';

const defaultConfig: AppConfig = {
  shortcut: 'CommandOrControl+Shift+V',
  max_history_size: 20,
  knowledge_trash_retention_days: DEFAULT_KNOWLEDGE_TRASH_RETENTION_DAYS,
  language: 'auto',
  theme: 'auto',
  compact_mode: false,
  clear_pinned_on_clear: false,
  clear_collected_on_clear: false,
  screenshot_shortcut: 'CommandOrControl+Shift+S',
};

const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');

function applyTheme(theme: string) {
  const isDark = theme === 'dark' || (theme === 'auto' && mediaQuery.matches);
  document.documentElement.classList.toggle('dark', isDark);
}

function getEffectiveLanguage(language: string) {
  return language === 'auto' ? (navigator.language.startsWith('zh') ? 'zh' : 'en') : language;
}

export function settingsValues(nextConfig: AppConfig) {
  return {
    shortcut: nextConfig.shortcut,
    screenshotShortcut: nextConfig.screenshot_shortcut || 'CommandOrControl+Shift+S',
    maxSize: nextConfig.max_history_size,
    knowledgeTrashRetentionDays: String(
      parseKnowledgeTrashRetentionDays(String(nextConfig.knowledge_trash_retention_days)) ??
        DEFAULT_KNOWLEDGE_TRASH_RETENTION_DAYS
    ),
    language: nextConfig.language || 'auto',
    theme: nextConfig.theme || 'auto',
    compactMode: nextConfig.compact_mode || false,
    clearPinnedOnClear: nextConfig.clear_pinned_on_clear || false,
    clearCollectedOnClear: nextConfig.clear_collected_on_clear || false,
    screenshotFormat: (nextConfig.screenshot_format as 'png' | 'jpeg' | 'webp') || 'png',
    screenshotQuality: nextConfig.screenshot_quality ?? 90,
    screenshotSaveAction:
      (nextConfig.screenshot_save_action as 'clipboard' | 'file' | 'both') || 'clipboard',
    apiKey: nextConfig.anthropic_api_key ?? '',
    aiModel: nextConfig.ai_model ?? 'claude-opus-4-5',
    provider: nextConfig.provider ?? 'anthropic',
    baseUrl: nextConfig.api_base_url ?? '',
  };
}

export function useSettings() {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [config, setConfig] = useState<AppConfig>(defaultConfig);
  const [isRecording, setIsRecording] = useState(false);
  const [isRecordingScreenshotShortcut, setIsRecordingScreenshotShortcut] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isAutoStart, setIsAutoStart] = useState(false);
  const configRef = useRef(config);
  const isRecordingRef = useRef(isRecording);
  const isRecordingScreenshotShortcutRef = useRef(isRecordingScreenshotShortcut);

  useEffect(() => {
    configRef.current = config;
  }, [config]);

  useEffect(() => {
    isRecordingRef.current = isRecording;
  }, [isRecording]);

  useEffect(() => {
    isRecordingScreenshotShortcutRef.current = isRecordingScreenshotShortcut;
  }, [isRecordingScreenshotShortcut]);

  useEffect(() => {
    const handleSystemThemeChange = () => {
      if (configRef.current.theme === 'auto') {
        applyTheme('auto');
      }
    };

    mediaQuery.addEventListener('change', handleSystemThemeChange);
    return () => mediaQuery.removeEventListener('change', handleSystemThemeChange);
  }, []);

  useEffect(() => {
    return () => {
      if (isRecordingRef.current) {
        invoke('set_recording_shortcut', { isRecording: false }).catch(console.error);
      }
      if (isRecordingScreenshotShortcutRef.current) {
        invoke('set_recording_screenshot_shortcut', { isRecording: false }).catch(console.error);
      }
    };
  }, []);

  const loadConfig = useCallback(async () => {
    try {
      const nextConfig = await invoke<AppConfig>('get_config');
      setConfig(nextConfig);

      await i18next.changeLanguage(getEffectiveLanguage(nextConfig.language || 'auto'));
      applyTheme(nextConfig.theme || 'auto');
      setIsPaused(await invoke<boolean>('get_paused'));
    } catch (error) {
      console.error('Failed to load config:', error);
    }
  }, []);

  const saveConfig = useCallback(
    async (draft: ReturnType<typeof settingsValues>) => {
      const knowledgeTrashRetentionDays = parseKnowledgeTrashRetentionDays(
        draft.knowledgeTrashRetentionDays
      );
      if (knowledgeTrashRetentionDays === null)
        throw new Error(t('settings.knowledgeTrashRetentionInvalid'));
      await invoke('save_config', {
        shortcut: draft.shortcut,
        maxHistorySize: draft.maxSize,
        knowledgeTrashRetentionDays,
        language: draft.language,
        theme: draft.theme,
        compactMode: draft.compactMode,
        clearPinnedOnClear: draft.clearPinnedOnClear,
        clearCollectedOnClear: draft.clearCollectedOnClear,
        screenshotShortcut: draft.screenshotShortcut,
        screenshotFormat: draft.screenshotFormat,
        screenshotQuality: draft.screenshotQuality,
        screenshotSaveAction: draft.screenshotSaveAction,
        anthropicApiKey: draft.apiKey || null,
        aiModel: draft.aiModel || null,
        provider: draft.provider,
        apiBaseUrl: draft.baseUrl || null,
      });
      await loadConfig();
      showToast(t('toast.settingsSaved'));
    },
    [loadConfig, showToast, t]
  );

  const refreshAutoStart = useCallback(() => {
    isEnabled().then(setIsAutoStart).catch(console.error);
  }, []);

  const toggleAutoStart = useCallback(async () => {
    try {
      if (isAutoStart) {
        await disable();
        setIsAutoStart(false);
        showToast(t('toast.autoStartDisabled'));
      } else {
        await enable();
        setIsAutoStart(true);
        showToast(t('toast.autoStartEnabled'));
      }
    } catch (error) {
      console.error('Failed to toggle autostart:', error);
    }
  }, [isAutoStart, showToast, t]);

  const togglePause = useCallback(async () => {
    try {
      const newState = !isPaused;
      await invoke('set_paused', { paused: newState });
      setIsPaused(newState);
      showToast(newState ? t('toast.recordingPaused') : t('toast.recordingResumed'));
    } catch (error) {
      console.error('Failed to toggle pause:', error);
    }
  }, [isPaused, showToast, t]);

  const startRecordingShortcut = useCallback(async () => {
    setIsRecording(true);
    await invoke('set_recording_shortcut', { isRecording: true });
  }, []);

  const startRecordingScreenshotShortcut = useCallback(async () => {
    setIsRecordingScreenshotShortcut(true);
    await invoke('set_recording_screenshot_shortcut', { isRecording: true });
  }, []);

  const stopRecordingShortcut = useCallback(() => {
    setIsRecording(false);
    invoke('set_recording_shortcut', { isRecording: false }).catch(console.error);
  }, []);

  const stopRecordingScreenshotShortcut = useCallback(() => {
    setIsRecordingScreenshotShortcut(false);
    invoke('set_recording_screenshot_shortcut', { isRecording: false }).catch(console.error);
  }, []);

  const setupConfigListeners = useCallback(async () => {
    const unlisteners: UnlistenFn[] = await Promise.all([
      listen('config-updated', () => {
        void loadConfig();
      }),
      listen('pause-state-changed', (event) => {
        setIsPaused(event.payload as boolean);
      }),
    ]);

    return () => {
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [loadConfig]);

  return {
    config,
    isRecording,
    isRecordingScreenshotShortcut,
    isPaused,
    isAutoStart,
    loadConfig,
    saveConfig,
    refreshAutoStart,
    toggleAutoStart,
    togglePause,
    startRecordingShortcut,
    startRecordingScreenshotShortcut,
    stopRecordingShortcut,
    stopRecordingScreenshotShortcut,
    setupConfigListeners,
  };
}
