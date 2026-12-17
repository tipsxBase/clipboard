import { useEffect, useState, useCallback, useRef } from 'react';
import { Link, Navigate, useBlocker, useOutletContext, useParams } from 'react-router-dom';
import { WorkspaceSidebar } from '@/components/root-layout/WorkspaceSidebar';
import type { WorkspaceOutletContext } from '@/components/root-layout/workspaceContext';
import { settingsValues } from '@/hooks/useSettings';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from '@/components/ui/alert-dialog';
import { cn } from '@/lib/utils';
import {
  Settings,
  Info,
  Cloud,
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
import { Dialog, DialogContent } from '@/components/ui/dialog';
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
import { SyncSettings } from '@/features/sync/SyncSettings';
import { AboutClipo } from './AboutClipo';
import {
  MAX_KNOWLEDGE_TRASH_RETENTION_DAYS,
  MIN_KNOWLEDGE_TRASH_RETENTION_DAYS,
  parseKnowledgeTrashRetentionDays,
} from '@/lib/knowledgeTrashRetention';
import type { Rule } from '@/types';

// Language options
const LANGUAGES = [
  { value: 'auto', label: 'settings.languageAuto' },
  { value: 'en', label: 'English' },
  { value: 'zh', label: '中文' },
];

// Theme options
const THEMES = [
  { value: 'auto', label: 'settings.themeAuto' },
  { value: 'light', label: 'settings.themeLight' },
  { value: 'dark', label: 'settings.themeDark' },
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

const categories = [
  ['general', 'general', Settings],
  ['appearance', 'appearance', Palette],
  ['shortcuts', 'shortcuts', Keyboard],
  ['screenshot', 'screenshot', ImageIcon],
  ['clipboard', 'history', History],
  ['knowledge', 'knowledge', BookOpen],
  ['sync', 'dataSync', Cloud],
  ['ai', 'aiSettings', Bot],
  ['automation', 'automationRules', Zap],
  ['about', 'aboutClipo', Info],
] as const;

type Draft = ReturnType<typeof settingsValues>;

export function SettingsPage() {
  const { settings } = useOutletContext<WorkspaceOutletContext>();
  const { section } = useParams();
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [section]);
  const category = categories.find(([id]) => id === section);
  const { refreshAutoStart, stopRecordingShortcut, stopRecordingScreenshotShortcut } = settings;
  const saved = settingsValues(settings.config);
  const [changes, setChanges] = useState<Partial<Draft>>({});
  const draft = { ...saved, ...changes };
  const dirty = (Object.keys(changes) as (keyof Draft)[]).some((key) => draft[key] !== saved[key]);
  const saveInFlight = useRef(false);
  const [syncSetup, setSyncSetup] = useState(false);
  const blocker = useBlocker(
    ({ nextLocation }) =>
      (dirty || syncSetup || saveInFlight.current) &&
      !nextLocation.pathname.startsWith('/settings/')
  );
  const { t } = useTranslation();
  const { rules, loadRules, addRule, updateRule, deleteRule, toggleRuleEnabled } = useRules();

  const [editingRule, setEditingRule] = useState<Rule | null>(null);
  const [showRuleEditor, setShowRuleEditor] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const invalidRetention =
    parseKnowledgeTrashRetentionDays(draft.knowledgeTrashRetentionDays) === null;

  function update<K extends keyof Draft>(key: K) {
    return (value: Draft[K]) => {
      setSaveError('');
      setChanges((current) => ({ ...current, [key]: value }));
    };
  }
  function resetDraft() {
    setSaveError('');
    setChanges({});
  }

  useEffect(() => {
    refreshAutoStart();
  }, [refreshAutoStart]);
  useEffect(() => {
    if (section === 'automation') void loadRules();
  }, [section, loadRules]);
  useEffect(() => {
    if (section !== 'shortcuts') return;
    return () => {
      stopRecordingShortcut();
      stopRecordingScreenshotShortcut();
    };
  }, [section, stopRecordingShortcut, stopRecordingScreenshotShortcut]);

  async function handleSave() {
    if (invalidRetention || saveInFlight.current) return;
    saveInFlight.current = true;
    setIsSaving(true);
    setSaveError('');
    try {
      await settings.saveConfig(draft);
      resetDraft();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      saveInFlight.current = false;
      setIsSaving(false);
    }
  }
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

  function handleProviderChange(provider: string) {
    const preset = PROVIDER_PRESETS[provider as keyof typeof PROVIDER_PRESETS];
    setSaveError('');
    setChanges((current) => ({ ...current, provider, baseUrl: preset.baseUrl, aiModel: '' }));
  }
  const currentPreset =
    PROVIDER_PRESETS[draft.provider as keyof typeof PROVIDER_PRESETS] ?? PROVIDER_PRESETS.custom;

  if (!category) return <Navigate replace to="/settings/general" />;
  return (
    <div className="flex h-full min-w-0">
      <WorkspaceSidebar label={t('settings.title')}>
        <div className="px-5 py-3">
          <h1 className="text-base font-semibold">{t('settings.title')}</h1>
        </div>
        <nav
          className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-2 pb-3"
          aria-label={t('settings.title')}
        >
          {categories.map(([id, label, Icon]) => (
            <Link
              key={id}
              to={'/settings/' + id}
              replace
              aria-current={section === id ? 'page' : undefined}
              className={cn(
                'flex items-center gap-3 rounded-md px-3 py-2 text-sm',
                id === 'about' && 'mt-auto',
                section === id
                  ? 'bg-primary/10 font-medium text-primary'
                  : 'text-muted-foreground hover:bg-accent hover:text-foreground'
              )}
            >
              <Icon aria-hidden className="size-4 shrink-0" />
              {t('settings.' + label)}
              {id === 'knowledge' && invalidRetention && (
                <span
                  className="ml-auto text-destructive"
                  title={t('settings.knowledgeTrashRetentionInvalid')}
                >
                  !
                </span>
              )}
            </Link>
          ))}
        </nav>
      </WorkspaceSidebar>
      <section className="workspace-content flex min-w-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto" ref={scrollRef}>
          <div className="mx-auto max-w-3xl px-6 py-7 lg:px-10">
            <h2 id="settings-heading" className="mb-6 border-b pb-4 text-xl font-semibold">
              {t('settings.' + category[1])}
            </h2>
            <fieldset disabled={isSaving} className="min-w-0 space-y-5">
              {section === 'general' && (
                <div className="space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-5">
                    <Label htmlFor="settings-language">{t('settings.language')}</Label>
                    <Select value={draft.language} onValueChange={update('language')}>
                      <SelectTrigger id="settings-language" className="h-9 w-48 max-w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {LANGUAGES.map((lang) => (
                          <SelectItem key={lang.value} value={lang.value}>
                            {lang.value === 'auto' ? t(lang.label) : lang.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  {/* Autostart */}
                  <div className="flex items-center justify-between">
                    <div className="space-y-1">
                      <Label htmlFor="settings-autostart">{t('settings.startAtLogin')}</Label>
                      <p className="text-xs text-muted-foreground">{t('settings.autoStartHelp')}</p>
                    </div>
                    <Switch
                      id="settings-autostart"
                      checked={settings.isAutoStart}
                      onCheckedChange={settings.toggleAutoStart}
                    />
                  </div>
                </div>
              )}
              {section === 'appearance' && (
                <div className="space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-5">
                    <Label htmlFor="settings-theme">{t('settings.theme')}</Label>
                    <Select value={draft.theme} onValueChange={update('theme')}>
                      <SelectTrigger id="settings-theme" className="h-9 w-48 max-w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {THEMES.map((theme) => (
                          <SelectItem key={theme.value} value={theme.value}>
                            {t(theme.label)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex items-center justify-between">
                    <Label htmlFor="settings-compact">{t('settings.compactMode')}</Label>
                    <Switch
                      id="settings-compact"
                      checked={draft.compactMode}
                      onCheckedChange={update('compactMode')}
                    />
                  </div>
                </div>
              )}
              {section === 'shortcuts' && (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <Label className="text-xs">{t('settings.globalShortcut')}</Label>
                    <ShortcutRecorder
                      value={draft.shortcut}
                      onChange={update('shortcut')}
                      onRecordingChange={(recording) =>
                        recording
                          ? settings.startRecordingShortcut()
                          : settings.stopRecordingShortcut()
                      }
                    />
                  </div>

                  <div className="space-y-2">
                    <Label className="text-xs">{t('settings.screenshotShortcut')}</Label>
                    <ShortcutRecorder
                      value={draft.screenshotShortcut}
                      onChange={update('screenshotShortcut')}
                      onRecordingChange={(recording) =>
                        recording
                          ? settings.startRecordingScreenshotShortcut()
                          : settings.stopRecordingScreenshotShortcut()
                      }
                    />
                  </div>
                </div>
              )}
              {section === 'screenshot' && (
                <div className="space-y-4">
                  <div className="grid sm:grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label className="text-xs">{t('settings.format')}</Label>
                      <Select
                        value={draft.screenshotFormat}
                        onValueChange={(v) =>
                          update('screenshotFormat')(v as 'png' | 'jpeg' | 'webp')
                        }
                      >
                        <SelectTrigger className="h-9 w-full">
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
                        value={draft.screenshotSaveAction}
                        onValueChange={(v) =>
                          update('screenshotSaveAction')(v as 'clipboard' | 'file' | 'both')
                        }
                      >
                        <SelectTrigger className="h-9 w-full">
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

                  {draft.screenshotFormat !== 'png' && (
                    <div className="space-y-2">
                      <Label className="text-xs">{t('settings.quality')}</Label>
                      <div className="flex items-center gap-4">
                        <Progress value={draft.screenshotQuality} className="flex-1 h-2" />
                        <span className="text-sm font-mono">{draft.screenshotQuality}%</span>
                      </div>
                      <input
                        type="range"
                        min="1"
                        max="100"
                        value={draft.screenshotQuality}
                        onChange={(e) => update('screenshotQuality')(Number(e.target.value))}
                        className="w-full"
                      />
                    </div>
                  )}
                </div>
              )}
              {section === 'clipboard' && (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <Label className="text-xs">{t('settings.historySize')}</Label>
                    <Input
                      type="number"
                      value={draft.maxSize}
                      onChange={(e) => {
                        const n = e.target.valueAsNumber;
                        if (Number.isInteger(n) && n >= 10 && n <= 500) update('maxSize')(n);
                      }}
                      className="h-9"
                      min={10}
                      max={500}
                    />
                  </div>

                  <div className="flex items-center justify-between">
                    <Label className="text-xs">{t('settings.clearPinned')}</Label>
                    <Switch
                      checked={draft.clearPinnedOnClear}
                      onCheckedChange={update('clearPinnedOnClear')}
                    />
                  </div>

                  <div className="flex items-center justify-between">
                    <Label className="text-xs">{t('settings.clearCollected')}</Label>
                    <Switch
                      checked={draft.clearCollectedOnClear}
                      onCheckedChange={update('clearCollectedOnClear')}
                    />
                  </div>
                </div>
              )}
              {section === 'ai' && (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <Label className="text-xs">{t('settings.aiProvider', 'Provider')}</Label>
                    <Select value={draft.provider} onValueChange={handleProviderChange}>
                      <SelectTrigger className="h-9 w-full">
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
                        value={draft.apiKey}
                        onChange={(e) => update('apiKey')(e.target.value)}
                        placeholder={currentPreset.keyPlaceholder}
                        className="h-9 font-mono text-xs"
                      />
                    </div>
                  )}

                  <div className="space-y-2">
                    <Label className="text-xs">{t('settings.aiModel', 'Model')}</Label>
                    <Input
                      value={draft.aiModel}
                      onChange={(e) => update('aiModel')(e.target.value)}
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
                      value={draft.baseUrl}
                      onChange={(e) => update('baseUrl')(e.target.value)}
                      placeholder={currentPreset.baseUrl || 'https://...'}
                      className="h-9 font-mono text-xs"
                    />
                  </div>
                </div>
              )}
              {section === 'knowledge' && (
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
                    value={draft.knowledgeTrashRetentionDays}
                    onChange={(event) => update('knowledgeTrashRetentionDays')(event.target.value)}
                    aria-describedby={
                      invalidRetention
                        ? 'knowledge-trash-retention-help knowledge-trash-retention-error'
                        : 'knowledge-trash-retention-help'
                    }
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
              )}
              <div hidden={section !== 'sync'}>
                <SyncSettings onSetupChange={setSyncSetup} />
              </div>
              {section === 'automation' && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <Button type="button" size="sm" variant="outline" onClick={handleAddRule}>
                      <Plus className="w-4 h-4" />
                      {t('rules.addRule')}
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
              )}

              {section === 'about' && <AboutClipo />}
            </fieldset>
          </div>
        </div>
        {(dirty || saveError || isSaving) && (
          <footer className="border-t bg-background">
            <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-2 px-6 py-3 lg:px-10">
              {saveError && (
                <p
                  role="alert"
                  className="w-full max-h-16 overflow-auto break-words text-sm text-destructive"
                >
                  {t('toast.settingsSaveError')}
                  {saveError}
                </p>
              )}
              {invalidRetention ? (
                <Link
                  replace
                  to="/settings/knowledge"
                  className="text-xs text-destructive underline"
                >
                  {t('settings.knowledgeTrashRetentionInvalid')}
                </Link>
              ) : (
                <span className="text-sm text-muted-foreground">{t('settings.unsaved')}</span>
              )}
              <Button
                className="ml-auto"
                variant="outline"
                disabled={isSaving}
                onClick={resetDraft}
              >
                {t('settings.cancel')}
              </Button>
              <Button disabled={invalidRetention || isSaving} onClick={handleSave}>
                {t('settings.save')}
              </Button>
            </div>
          </footer>
        )}
      </section>
      <AlertDialog
        open={blocker.state === 'blocked'}
        onOpenChange={(open) => {
          if (!open && blocker.state === 'blocked') blocker.reset();
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle>{t('settings.unsaved')}</AlertDialogTitle>
          <AlertDialogDescription>{t('settings.leaveHelp')}</AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('settings.keepEditing')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={isSaving}
              onClick={(event) => {
                event.preventDefault();
                blocker.proceed?.();
              }}
            >
              {t('settings.discard')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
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
    </div>
  );
}
