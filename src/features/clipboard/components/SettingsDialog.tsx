/**
 * SettingsDialog - React Component
 *
 * Settings dialog with shortcut recording, screenshot preferences,
 * history settings, language, theme, compact mode, and automation rules.
 */
import { useEffect, useState, useCallback, useRef } from 'react';
import { enable, disable } from '@tauri-apps/plugin-autostart';
import {
  Settings,
  Keyboard,
  History,
  Palette,
  Zap,
  Plus,
  Edit2,
  Trash2,
  Power,
  Bot,
  BookOpen,
  Image as ImageIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Progress } from '@/components/ui/progress';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ShortcutRecorder } from '@/components/ShortcutRecorder';
import { RuleEditor } from '@/components/RuleEditor';
import { useRules } from '@/hooks/useRules';
import { PluginSettings } from '@/features/plugins/PluginSettings';
import { SyncSettings } from '@/features/sync/SyncSettings';
import { AboutClipoDialog } from './AboutClipoDialog';
import {
  MAX_KNOWLEDGE_TRASH_RETENTION_DAYS,
  MIN_KNOWLEDGE_TRASH_RETENTION_DAYS,
  parseKnowledgeTrashRetentionDays,
} from '@/lib/knowledgeTrashRetention';
import type { AppConfig, Rule } from '@/types';

// Language options
const LANGUAGES = [
  { value: 'auto', label: 'Auto' },
  { value: 'en', label: 'English' },
  { value: 'zh', label: '中文' },
];

// Theme options
const THEMES = [
  { value: 'auto', label: 'Auto' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

const SCREENSHOT_FORMATS = [
  { value: 'png', label: 'PNG' },
  { value: 'jpeg', label: 'JPEG' },
  { value: 'webp', label: 'WebP' },
] as const;

const SCREENSHOT_SAVE_ACTIONS = [
  { value: 'clipboard', labelKey: 'settings.saveActionClipboard' },
  { value: 'file', labelKey: 'settings.saveActionFile' },
  { value: 'both', labelKey: 'settings.saveActionBoth' },
] as const;

// Provider presets for AI settings
const PROVIDER_PRESETS = {
  anthropic: {
    label: 'Anthropic (Claude)',
    baseUrl: '',
    model: 'claude-opus-4-5',
    keyPlaceholder: 'sk-ant-...',
    requiresKey: true,
  },
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o',
    keyPlaceholder: 'sk-...',
    requiresKey: true,
  },
  gemini: {
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-pro',
    keyPlaceholder: 'AIza...',
    requiresKey: true,
  },
  deepseek: {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    keyPlaceholder: 'sk-...',
    requiresKey: true,
  },
  moonshot: {
    label: 'Moonshot (Kimi)',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'moonshot-v1-8k',
    keyPlaceholder: 'sk-...',
    requiresKey: true,
  },
  groq: {
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
    keyPlaceholder: 'gsk_...',
    requiresKey: true,
  },
  ollama: {
    label: 'Ollama (Local)',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen3:8b',
    keyPlaceholder: '',
    requiresKey: false,
  },
  azure: {
    label: 'Azure OpenAI',
    baseUrl: '',
    model: '',
    keyPlaceholder: 'your-azure-api-key',
    requiresKey: true,
  },
  custom: {
    label: 'Custom',
    baseUrl: '',
    model: '',
    keyPlaceholder: 'sk-...',
    requiresKey: true,
  },
} as const;

export function SettingsDialog({
  open,
  onOpenChange,
  config: _config,
  tempShortcut,
  tempScreenshotShortcut,
  tempMaxSize,
  tempKnowledgeTrashRetentionDays,
  tempLanguage,
  tempTheme,
  tempCompactMode,
  tempClearPinnedOnClear,
  tempClearCollectedOnClear,
  tempScreenshotFormat,
  tempScreenshotQuality,
  tempScreenshotSaveAction,
  tempApiKey,
  tempAiModel,
  tempProvider,
  tempBaseUrl,
  isRecording: _isRecording,
  isRecordingScreenshotShortcut: _isRecordingScreenshotShortcut,
  isAutoStart,
  onSetTempShortcut,
  onSetTempScreenshotShortcut,
  onSetTempMaxSize,
  onSetTempKnowledgeTrashRetentionDays,
  onSetTempLanguage,
  onSetTempTheme,
  onSetTempCompactMode,
  onSetTempClearPinnedOnClear,
  onSetTempClearCollectedOnClear,
  onSetTempScreenshotFormat,
  onSetTempScreenshotQuality,
  onSetTempScreenshotSaveAction,
  onSetTempApiKey,
  onSetTempAiModel,
  onSetTempProvider,
  onSetTempBaseUrl,
  onStartRecordingShortcut,
  onStartRecordingScreenshotShortcut,
  onStopRecordingShortcut,
  onStopRecordingScreenshotShortcut,
  onToggleAutoStart,
  onSaveConfig,
  onLoadConfig,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: AppConfig;
  tempShortcut: string;
  tempScreenshotShortcut: string;
  tempMaxSize: number;
  tempKnowledgeTrashRetentionDays: string;
  tempLanguage: string;
  tempTheme: string;
  tempCompactMode: boolean;
  tempClearPinnedOnClear: boolean;
  tempClearCollectedOnClear: boolean;
  tempScreenshotFormat: 'png' | 'jpeg' | 'webp';
  tempScreenshotQuality: number;
  tempScreenshotSaveAction: 'clipboard' | 'file' | 'both';
  isRecording: boolean;
  isRecordingScreenshotShortcut: boolean;
  isAutoStart: boolean;
  onSetTempShortcut: (v: string) => void;
  onSetTempScreenshotShortcut: (v: string) => void;
  onSetTempMaxSize: (v: number) => void;
  onSetTempKnowledgeTrashRetentionDays: (v: string) => void;
  onSetTempLanguage: (v: string) => void;
  onSetTempTheme: (v: string) => void;
  onSetTempCompactMode: (v: boolean) => void;
  onSetTempClearPinnedOnClear: (v: boolean) => void;
  onSetTempClearCollectedOnClear: (v: boolean) => void;
  onSetTempScreenshotFormat: (v: 'png' | 'jpeg' | 'webp') => void;
  onSetTempScreenshotQuality: (v: number) => void;
  onSetTempScreenshotSaveAction: (v: 'clipboard' | 'file' | 'both') => void;
  tempApiKey: string;
  tempAiModel: string;
  tempProvider: string;
  tempBaseUrl: string;
  onSetTempApiKey: (v: string) => void;
  onSetTempAiModel: (v: string) => void;
  onSetTempProvider: (v: string) => void;
  onSetTempBaseUrl: (v: string) => void;
  onStartRecordingShortcut: () => void;
  onStartRecordingScreenshotShortcut: () => void;
  onStopRecordingShortcut: () => void;
  onStopRecordingScreenshotShortcut: () => void;
  onToggleAutoStart: () => void;
  onSaveConfig: () => Promise<void>;
  onLoadConfig: () => void;
}) {
  const { t } = useTranslation();
  const { rules, loadRules, addRule, updateRule, deleteRule, toggleRuleEnabled } = useRules();

  const [editingRule, setEditingRule] = useState<Rule | null>(null);
  const [showRuleEditor, setShowRuleEditor] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const saveInFlight = useRef(false);
  const invalidRetention = parseKnowledgeTrashRetentionDays(tempKnowledgeTrashRetentionDays) === null;

  // Load rules and config on open
  useEffect(() => {
    if (open) {
      setSaveError('');
      loadRules();
      onLoadConfig();
    }
  }, [open, loadRules, onLoadConfig]);

  // Handle autostart toggle
  const handleAutostartToggle = useCallback(
    async (enabled: boolean) => {
      try {
        if (enabled) {
          await enable();
        } else {
          await disable();
        }
        onToggleAutoStart();
      } catch (error) {
        console.error('Failed to toggle autostart:', error);
      }
    },
    [onToggleAutoStart]
  );

  // Handle save
  const handleSave = useCallback(async () => {
    if (invalidRetention || saveInFlight.current) return;
    saveInFlight.current = true;
    setIsSaving(true);
    setSaveError('');
    try {
      await onSaveConfig();
      onOpenChange(false);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      saveInFlight.current = false;
      setIsSaving(false);
    }
  }, [invalidRetention, onSaveConfig, onOpenChange]);

  // Handle rule edit
  const handleEditRule = useCallback((rule: Rule) => {
    setEditingRule(rule);
    setShowRuleEditor(true);
  }, []);

  // Handle rule delete
  const handleDeleteRule = useCallback(
    async (rule: Rule) => {
      await deleteRule(rule.id);
      await loadRules();
    },
    [deleteRule, loadRules]
  );

  // Handle rule add
  const handleAddRule = useCallback(() => {
    setEditingRule(null);
    setShowRuleEditor(true);
  }, []);

  // Handle rule save
  const handleSaveRule = useCallback(
    async (rule: Rule) => {
      if (editingRule) {
        await updateRule(rule);
      } else {
        await addRule(rule);
      }
      setShowRuleEditor(false);
      setEditingRule(null);
      await loadRules();
    },
    [editingRule, updateRule, addRule, loadRules]
  );

  // Handle rule toggle
  const handleToggleRule = useCallback(
    async (rule: Rule) => {
      await toggleRuleEnabled(rule);
      await loadRules();
    },
    [toggleRuleEnabled, loadRules]
  );

  // Cancel recording on close
  useEffect(() => {
    if (!open) {
      onStopRecordingShortcut();
      onStopRecordingScreenshotShortcut();
    }
  }, [open, onStopRecordingShortcut, onStopRecordingScreenshotShortcut]);

  // Handle number input change
  const handleMaxSizeChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const value = parseInt(e.target.value);
      if (!isNaN(value) && value >= 10 && value <= 500) {
        onSetTempMaxSize(value);
      }
    },
    [onSetTempMaxSize]
  );

  const handleQualityChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      onSetTempScreenshotQuality(Number(e.target.value));
    },
    [onSetTempScreenshotQuality]
  );

  // Handle provider preset change — auto-fill base URL and clear model
  const handleProviderChange = useCallback(
    (p: string) => {
      const preset = PROVIDER_PRESETS[p as keyof typeof PROVIDER_PRESETS];
      onSetTempProvider(p);
      if (preset) {
        onSetTempBaseUrl(preset.baseUrl);
        onSetTempAiModel('');
      }
    },
    [onSetTempProvider, onSetTempBaseUrl, onSetTempAiModel]
  );

  const currentPreset =
    PROVIDER_PRESETS[tempProvider as keyof typeof PROVIDER_PRESETS] ?? PROVIDER_PRESETS.custom;

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => {
        if (!saveInFlight.current) onOpenChange(next);
      }}>
        <DialogContent
          className="w-[80vw] max-w-[800px] h-[80vh] overflow-hidden"
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <div className="overflow-y-auto h-full pr-2">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Settings className="w-5 h-5" />
                {t('settings.title')}
              </DialogTitle>
              <DialogDescription>{t('settings.description')}</DialogDescription>
              <div>
                <AboutClipoDialog />
              </div>
            </DialogHeader>

            <div className="space-y-6 py-4">
              {open && <SyncSettings />}
              {/* Shortcuts */}
              <div className="space-y-4">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <Keyboard className="w-4 h-4 text-muted-foreground" />
                  {t('settings.shortcuts')}
                </div>

                <div className="space-y-2">
                  <Label className="text-xs">{t('settings.globalShortcut')}</Label>
                  <ShortcutRecorder
                    value={tempShortcut}
                    onChange={onSetTempShortcut}
                    onRecordingChange={(recording) =>
                      recording ? onStartRecordingShortcut() : onStopRecordingShortcut()
                    }
                  />
                </div>

                <div className="space-y-2">
                  <Label className="text-xs">{t('settings.screenshotShortcut')}</Label>
                  <ShortcutRecorder
                    value={tempScreenshotShortcut}
                    onChange={onSetTempScreenshotShortcut}
                    onRecordingChange={(recording) =>
                      recording
                        ? onStartRecordingScreenshotShortcut()
                        : onStopRecordingScreenshotShortcut()
                    }
                  />
                </div>
              </div>

              {/* Screenshot Settings */}
              <div className="space-y-4">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <ImageIcon className="w-4 h-4 text-muted-foreground" />
                  {t('settings.screenshot')}
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label className="text-xs">{t('settings.format')}</Label>
                    <Select
                      value={tempScreenshotFormat}
                      onValueChange={(v) => onSetTempScreenshotFormat(v as 'png' | 'jpeg' | 'webp')}
                    >
                      <SelectTrigger className="h-9">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {SCREENSHOT_FORMATS.map((format) => (
                          <SelectItem key={format.value} value={format.value}>
                            {format.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-2">
                    <Label className="text-xs">{t('settings.saveAction')}</Label>
                    <Select
                      value={tempScreenshotSaveAction}
                      onValueChange={(v) =>
                        onSetTempScreenshotSaveAction(v as 'clipboard' | 'file' | 'both')
                      }
                    >
                      <SelectTrigger className="h-9">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {SCREENSHOT_SAVE_ACTIONS.map((action) => (
                          <SelectItem key={action.value} value={action.value}>
                            {t(action.labelKey)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {tempScreenshotFormat !== 'png' && (
                  <div className="space-y-2">
                    <Label className="text-xs">{t('settings.quality')}</Label>
                    <div className="flex items-center gap-4">
                      <Progress value={tempScreenshotQuality} className="flex-1 h-2" />
                      <span className="text-sm font-mono">{tempScreenshotQuality}%</span>
                    </div>
                    <input
                      type="range"
                      min="1"
                      max="100"
                      value={tempScreenshotQuality}
                      onChange={handleQualityChange}
                      className="w-full"
                    />
                  </div>
                )}
              </div>

              {/* History Settings */}
              <div className="space-y-4">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <History className="w-4 h-4 text-muted-foreground" />
                  {t('settings.history')}
                </div>

                <div className="space-y-2">
                  <Label className="text-xs">{t('settings.historySize')}</Label>
                  <Input
                    type="number"
                    value={tempMaxSize}
                    onChange={handleMaxSizeChange}
                    className="h-9"
                    min={10}
                    max={500}
                  />
                </div>

                <div className="flex items-center justify-between">
                  <Label className="text-xs">{t('settings.clearPinned')}</Label>
                  <Switch
                    checked={tempClearPinnedOnClear}
                    onCheckedChange={onSetTempClearPinnedOnClear}
                  />
                </div>

                <div className="flex items-center justify-between">
                  <Label className="text-xs">{t('settings.clearCollected')}</Label>
                  <Switch
                    checked={tempClearCollectedOnClear}
                    onCheckedChange={onSetTempClearCollectedOnClear}
                  />
                </div>
              </div>

              <section className="space-y-3" aria-labelledby="knowledge-settings-heading">
                <h2 id="knowledge-settings-heading" className="flex items-center gap-2 text-sm font-medium">
                  <BookOpen aria-hidden="true" className="size-4 text-muted-foreground" />
                  {t('settings.knowledge')}
                </h2>
                <div className="space-y-2">
                  <Label htmlFor="knowledge-trash-retention-days" className="text-xs">
                    {t('settings.knowledgeTrashRetentionDays')}
                  </Label>
                  <Input
                    id="knowledge-trash-retention-days"
                    type="number"
                    inputMode="numeric"
                    min={MIN_KNOWLEDGE_TRASH_RETENTION_DAYS}
                    max={MAX_KNOWLEDGE_TRASH_RETENTION_DAYS}
                    step={1}
                    className="h-9 w-28"
                    value={tempKnowledgeTrashRetentionDays}
                    onChange={(event) => onSetTempKnowledgeTrashRetentionDays(event.target.value)}
                    aria-describedby={invalidRetention
                      ? 'knowledge-trash-retention-help knowledge-trash-retention-error'
                      : 'knowledge-trash-retention-help'}
                    aria-invalid={invalidRetention}
                    disabled={isSaving}
                  />
                  <p id="knowledge-trash-retention-help" className="text-xs text-muted-foreground">
                    {t('settings.knowledgeTrashRetentionHelp')}
                  </p>
                  {invalidRetention && (
                    <p id="knowledge-trash-retention-error" className="text-xs text-destructive">
                      {t('settings.knowledgeTrashRetentionInvalid')}
                    </p>
                  )}
                </div>
              </section>

              {/* Appearance */}
              <div className="space-y-4">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <Palette className="w-4 h-4 text-muted-foreground" />
                  {t('settings.appearance')}
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label className="text-xs">{t('settings.language')}</Label>
                    <Select value={tempLanguage} onValueChange={onSetTempLanguage}>
                      <SelectTrigger className="h-9">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {LANGUAGES.map((lang) => (
                          <SelectItem key={lang.value} value={lang.value}>
                            {lang.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-2">
                    <Label className="text-xs">{t('settings.theme')}</Label>
                    <Select value={tempTheme} onValueChange={onSetTempTheme}>
                      <SelectTrigger className="h-9">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {THEMES.map((theme) => (
                          <SelectItem key={theme.value} value={theme.value}>
                            {theme.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <Label className="text-xs">{t('settings.compactMode')}</Label>
                  <Switch checked={tempCompactMode} onCheckedChange={onSetTempCompactMode} />
                </div>
              </div>

              {/* Autostart */}
              <div className="flex items-center justify-between">
                <Label className="text-xs">{t('settings.startAtLogin')}</Label>
                <Switch checked={isAutoStart} onCheckedChange={handleAutostartToggle} />
              </div>

              {/* AI Settings */}
              <div className="space-y-4">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <Bot className="w-4 h-4 text-muted-foreground" />
                  {t('settings.aiSettings', 'AI Assistant')}
                </div>

                <div className="space-y-2">
                  <Label className="text-xs">{t('settings.aiProvider', 'Provider')}</Label>
                  <Select value={tempProvider} onValueChange={handleProviderChange}>
                    <SelectTrigger className="h-9">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(PROVIDER_PRESETS).map(([value, p]) => (
                        <SelectItem key={value} value={value}>
                          {p.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {currentPreset.requiresKey && (
                  <div className="space-y-2">
                    <Label className="text-xs">{t('settings.anthropicApiKey', 'API Key')}</Label>
                    <Input
                      type="password"
                      value={tempApiKey}
                      onChange={(e) => onSetTempApiKey(e.target.value)}
                      placeholder={currentPreset.keyPlaceholder}
                      className="h-9 font-mono text-xs"
                    />
                  </div>
                )}

                <div className="space-y-2">
                  <Label className="text-xs">{t('settings.aiModel', 'Model')}</Label>
                  <Input
                    value={tempAiModel}
                    onChange={(e) => onSetTempAiModel(e.target.value)}
                    placeholder={currentPreset.model || 'model-name'}
                    className="h-9 font-mono text-xs"
                  />
                </div>

                <div className="space-y-2">
                  <Label className="text-xs">
                    {t('settings.aiBaseUrl', 'API Base URL')}
                    <span className="ml-1 text-muted-foreground">
                      ({t('settings.aiBaseUrlHint', 'leave empty for default')})
                    </span>
                  </Label>
                  <Input
                    value={tempBaseUrl}
                    onChange={(e) => onSetTempBaseUrl(e.target.value)}
                    placeholder={currentPreset.baseUrl || 'https://...'}
                    className="h-9 font-mono text-xs"
                  />
                </div>
              </div>

              <PluginSettings />

              {/* Automation Rules */}
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <Zap className="w-4 h-4 text-muted-foreground" />
                    {t('settings.automationRules')}
                  </div>
                  <Button type="button" size="sm" variant="outline" onClick={handleAddRule}>
                    <Plus className="w-4 h-4" />
                  </Button>
                </div>

                <div className="space-y-2">
                  {rules.map((rule) => (
                    <div
                      key={rule.id}
                      className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2"
                    >
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            className={`h-6 w-6 ${rule.enabled ? 'text-green-500' : 'text-muted-foreground'}`}
                            onClick={() => handleToggleRule(rule)}
                          >
                            <Power className="w-3 h-3" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>
                          {rule.enabled ? t('settings.ruleEnabled') : t('settings.ruleDisabled')}
                        </TooltipContent>
                      </Tooltip>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium">
                          {rule.name || 'Unnamed Rule'}
                        </div>
                        <div className="text-xs text-muted-foreground truncate">
                          {rule.conditions[0]?.field}: {rule.conditions[0]?.value}
                        </div>
                      </div>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            className="h-6 w-6"
                            onClick={() => handleEditRule(rule)}
                          >
                            <Edit2 className="w-3 h-3" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>{t('settings.editRule')}</TooltipContent>
                      </Tooltip>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            className="h-6 w-6 hover:text-destructive"
                            onClick={() => handleDeleteRule(rule)}
                          >
                            <Trash2 className="w-3 h-3" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>{t('settings.deleteRule')}</TooltipContent>
                      </Tooltip>
                    </div>
                  ))}
                  {rules.length === 0 && (
                    <div className="text-sm text-muted-foreground text-center py-4">
                      {t('settings.noRules')}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {saveError && <p role="alert" className="pb-3 text-sm text-destructive">
              {t('toast.settingsSaveError')}{saveError}
            </p>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={isSaving} onClick={() => onOpenChange(false)}>
                {t('settings.cancel')}
              </Button>
              <Button type="button" disabled={invalidRetention || isSaving} onClick={() => void handleSave()}>
                {t('settings.save')}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      {/* Rule Editor Dialog - rendered outside main dialog */}
      <Dialog open={showRuleEditor} onOpenChange={setShowRuleEditor}>
        <DialogContent className="w-[480px]">
          <RuleEditor
            rule={editingRule}
            collections={[]}
            onSave={handleSaveRule}
            onCancel={() => setShowRuleEditor(false)}
            onDelete={() => setShowRuleEditor(false)}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}

export default SettingsDialog;
