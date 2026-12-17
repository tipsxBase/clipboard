import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { Cloud, FolderOpen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';

const keys = {
  webdav: [
    ['url', 'WebDAV 目录 URL', 'WebDAV directory URL'],
    ['user', '用户名', 'Username'],
    ['appPassword', '应用密码', 'App password'],
  ],
  s3: [
    ['endpoint', '服务端点', 'Endpoint'],
    ['region', '区域', 'Region'],
    ['bucket', '存储桶', 'Bucket'],
    ['prefix', '对象前缀（默认 Clipo/）', 'Prefix (default Clipo/)'],
    ['accessKey', 'Access Key ID', 'Access Key ID'],
    ['secretKey', 'Secret Access Key', 'Secret Access Key'],
  ],
  folder: [['folder', '本地同步目录', 'Local sync folder']],
};
type Provider = keyof typeof keys;
type Status = {
  active: boolean;
  saved: boolean;
  provider: Provider;
  path?: string;
  last?: string;
  error?: string;
  history: boolean;
  chat: boolean;
};
type Action = 'folder' | 'test' | 'create' | 'join' | 'run' | 'restore' | 'stop';
const getStatus = () => invoke<Status>('sync_action', { action: 'status' });

export function SyncSettings({ onSetupChange }: { onSetupChange?: (active: boolean) => void }) {
  const { i18n } = useTranslation();
  const l = (zh: string, en: string) => (i18n?.language?.startsWith('zh') ? zh : en);
  const methods = { folder: l('本地文件夹', 'Local folder'), webdav: 'WebDAV', s3: 'S3' };
  const [status, setStatus] = useState<Status>();
  const [setup, setSetup] = useState(false);
  useEffect(() => {
    onSetupChange?.(setup);
  }, [setup, onSetupChange]);
  const [provider, setProvider] = useState<Provider>('folder');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [mode, setMode] = useState<'create' | 'join'>();
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [history, setHistory] = useState(false);
  const [chat, setChat] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [statusError, setStatusError] = useState('');
  const connected = status?.active || status?.saved;
  const creating = mode === 'create';
  const mismatch = creating && password !== repeat;
  const core = l(
    '知识库、收藏夹、常用片段及关联图片',
    'Knowledge, collections, snippets and linked images'
  );
  const historyLabel = l('剪贴板历史', 'Clipboard history');
  const chatLabel = l('OpenCode 会话正文', 'OpenCode transcripts');

  useEffect(() => {
    let current = true;
    const refresh = () =>
      getStatus().then(
        (value) => {
          if (current) {
            setStatus(value);
            setStatusError('');
          }
        },
        (e) => {
          if (current) setStatusError(String(e));
        }
      );
    if (busy) return;
    if (!status) void refresh();
    const timer = !status || status.active ? window.setInterval(refresh, 15000) : undefined;
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [status, busy]);

  function resetStep() {
    setPassword('');
    setRepeat('');
    setMode(undefined);
    setError('');
  }
  function resetSetup() {
    resetStep();
    setSetup(false);
    setFields({});
    setHistory(false);
    setChat(false);
    setProvider('folder');
  }
  function explain(message: string) {
    if (/File picker unavailable/.test(message))
      return l(
        '当前平台请手动输入文件夹路径，再点击「下一步」。',
        'Enter the folder path manually and select Next.'
      );
    if (/Repository identity changed|Unexpected repository file/.test(message))
      return l(
        '同步文件已发生意外变化，请检查同步位置和冲突文件。',
        'Check the destination for unexpected changes or conflicting files.'
      );
    if (connected && /Object not available yet/.test(message))
      return l(
        '部分文件尚未到达，请等待传输完成后重试。',
        'Some files are missing. Wait for the transfer to finish and retry.'
      );
    if (/Wrong password/.test(message))
      return l(
        '加密密码不正确，或同步数据已损坏。请核对密码。',
        'Check the encryption password. The password may be incorrect or the data damaged.'
      );
    if (/Unknown repository|Object not available yet|Invalid object$/.test(message))
      return l(
        '无法识别同步数据。请选择专用空文件夹，或等待已有的 Clipo 文件同步完成。',
        'Choose an empty location or wait for the existing Clipo files to finish syncing.'
      );
    if (/Choose an empty repository|Repository already exists/.test(message))
      return l(
        '目标位置已发生变化，请返回上一步重新检查。',
        'The destination changed. Go back and check again.'
      );
    if (
      /Choose a separate folder|Choose an existing folder|Cannot (read|list) folder/.test(message)
    )
      return l(
        '请选择应用数据目录之外、可读取的独立文件夹。',
        'Choose a readable folder outside the app data directory.'
      );
    if (/Invalid URL|Use an HTTPS/.test(message))
      return l(
        '请填写 HTTPS 地址，不要在地址中包含账号、密码或查询参数。',
        'Use an HTTPS URL without credentials or query parameters.'
      );
    if (/401|403/.test(message))
      return (
        l('请检查账号、密钥和访问权限。', 'Check your credentials and permissions. ') +
        ' (' +
        message +
        ')'
      );
    if (/Connection failed/.test(message))
      return l(
        '连接失败，请检查网络和服务地址。',
        'Connection failed. Check the network and service URL.'
      );
    return message;
  }
  async function run(action: Action) {
    setBusy(true);
    setError('');
    const checking = action === 'folder' || action === 'test';
    try {
      if (checking) {
        let target = fields;
        if (action === 'folder') {
          const folder = await invoke<string | null>('markdown_transfer', { action, keep: false });
          if (!folder) return;
          target = { folder };
          setFields(target);
        }
        const result = await invoke<{ empty: boolean }>('sync_action', {
          action: 'test',
          settings: { ...target, provider, enabled: true, password: '' },
        });
        if (typeof result?.empty !== 'boolean')
          throw Error(
            l('无法确认同步位置，请重试。', 'Could not verify the destination. Try again.')
          );
        setMode(result.empty ? 'create' : 'join');
        return;
      }
      await invoke('sync_action', {
        action,
        settings:
          action === 'create' || action === 'join'
            ? { ...fields, provider, enabled: true, history, chat, password }
            : null,
      });
      resetSetup();
    } catch (e) {
      if (action === 'stop' && String(e).includes('credential store'))
        setError(
          l(
            '同步已停用，请在系统凭证管理器中手动移除 Clipo.sync.v1。',
            'Sync stopped. Remove Clipo.sync.v1 from the system credential manager.'
          )
        );
      else if (action === 'restore')
        setError(
          l(
            '恢复失败，请检查系统钥匙串和同步位置。',
            'Restore failed. Check the system keychain and destination.'
          )
        );
      else setError(explain(String(e)));
    } finally {
      if (!checking) {
        try {
          const next = await getStatus();
          setStatus(next);
          setStatusError('');
          if (next.active && next.error) setError('');
          // The session can be active even if the first transfer failed.
          if (next.active && setup) resetSetup();
        } catch (e) {
          setStatusError(String(e));
        }
      }
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3 text-xs leading-relaxed">
      <div className="flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <Cloud className="size-4" />
          {l('启用同步', 'Enable sync')}
        </h3>
        <Switch
          aria-label={l('启用同步', 'Enable sync')}
          checked={Boolean(connected || setup)}
          disabled={busy || !status}
          onCheckedChange={(value) => {
            if (connected) void run('stop');
            else if (value) setSetup(true);
            else resetSetup();
          }}
        />
      </div>
      {connected && status ? (
        <>
          {status.active ? (
            <div className="space-y-2 rounded-lg border p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">
                  {status.error
                    ? l('同步失败', 'Sync failed')
                    : status.last
                      ? l('同步正常', 'Sync up to date')
                      : l('等待首次同步', 'Waiting for first sync')}
                </span>
                <Button type="button" size="sm" disabled={busy} onClick={() => void run('run')}>
                  {l('立即同步', 'Sync now')}
                </Button>
              </div>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 [&_dt]:text-muted-foreground">
                <dt>{l('同步方式', 'Method')}</dt>
                <dd>{methods[status.provider]}</dd>
                {status.path && (
                  <>
                    <dt>{l('同步文件夹', 'Folder')}</dt>
                    <dd className="break-all">{status.path}</dd>
                  </>
                )}
                {status.last && (
                  <>
                    <dt>{l('上次同步', 'Last sync')}</dt>
                    <dd>{status.last}</dd>
                  </>
                )}
                <dt>{l('同步内容', 'Content')}</dt>
                <dd>
                  {[core, status.history && historyLabel, status.chat && chatLabel]
                    .filter(Boolean)
                    .join(l('、', ', '))}
                </dd>
              </dl>
              {status.path && (
                <p className="text-muted-foreground">
                  {l(
                    '这里只显示本机写入结果，其他设备的接收进度请查看云盘。',
                    'Check your cloud drive for delivery to other devices.'
                  )}
                </p>
              )}
              {!status.saved && (
                <p role="alert">
                  {l(
                    '系统钥匙串未能保存凭证。仅本次会话可同步，重启后需重新设置。',
                    'Credentials could not be saved to the system keychain. Sync is active for this session only.'
                  )}
                </p>
              )}
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2">
              {l(
                '自动恢复未完成。请解锁系统钥匙串并确认同步位置可用。',
                'Unlock the system keychain and check the destination to restore sync.'
              )}
              <Button type="button" size="sm" disabled={busy} onClick={() => void run('restore')}>
                {l('重试恢复', 'Retry restore')}
              </Button>
            </div>
          )}
          <div className="flex items-center justify-between gap-3 text-muted-foreground">
            <p>
              {l(
                '更改同步内容或位置需先停止同步。停止后移除本机同步凭证，保留已有数据。',
                'Stop sync to change content or location. This removes saved credentials from this device and keeps your data.'
              )}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void run('stop')}
            >
              {l('停止同步', 'Stop sync')}
            </Button>
          </div>
        </>
      ) : !setup ? (
        <p className="text-muted-foreground">
          {l(
            '在多台设备之间同步知识库、收藏夹和常用片段。',
            'Sync knowledge, collections and snippets across devices.'
          )}
        </p>
      ) : (
        <fieldset disabled={busy} className="min-w-0 space-y-3">
          {!mode ? (
            <>
              <div className="flex flex-wrap gap-2">
                {(Object.keys(methods) as Provider[]).map((k) => (
                  <Button
                    key={k}
                    type="button"
                    size="sm"
                    aria-pressed={provider === k}
                    variant={provider === k ? 'default' : 'outline'}
                    onClick={() => {
                      if (provider === k) return;
                      setProvider(k);
                      setFields({});
                      resetStep();
                    }}
                  >
                    {methods[k]}
                  </Button>
                ))}
              </div>
              {provider === 'folder' ? (
                <>
                  <div className="flex items-center gap-2">
                    <Input
                      aria-label={l('同步文件夹', 'Sync folder')}
                      placeholder={l('选择或输入文件夹路径', 'Choose or enter a folder path')}
                      value={fields.folder ?? ''}
                      onChange={(e) => {
                        setFields({ folder: e.target.value });
                        setError('');
                      }}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void run('folder')}
                    >
                      <FolderOpen />
                      {l('选择文件夹', 'Choose folder')}
                    </Button>
                  </div>
                  <p className="text-muted-foreground">
                    {l(
                      '跨设备同步请使用 iCloud Drive、OneDrive 等云盘中的专用文件夹。选择后自动检查。',
                      'For multiple devices, choose a dedicated folder in iCloud Drive or OneDrive. Clipo checks it automatically.'
                    )}
                  </p>
                </>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  {keys[provider].map(([key, zh, en]) => (
                    <label
                      key={key}
                      className={key === 'url' ? 'col-span-2 space-y-1' : 'space-y-1'}
                    >
                      {l(zh, en)}
                      <Input
                        autoComplete="off"
                        type={['appPassword', 'secretKey'].includes(key) ? 'password' : 'text'}
                        value={fields[key] ?? ''}
                        onChange={(e) => {
                          setFields({ ...fields, [key]: e.target.value });
                          setError('');
                        }}
                      />
                    </label>
                  ))}
                </div>
              )}
              {(provider !== 'folder' || fields.folder) && (
                <div className="flex justify-end">
                  <Button
                    type="button"
                    size="sm"
                    disabled={keys[provider].some(
                      ([key]) =>
                        !['prefix', 'user', 'appPassword'].includes(key) && !fields[key]?.trim()
                    )}
                    onClick={() => void run('test')}
                  >
                    {l('下一步', 'Next')}
                  </Button>
                </div>
              )}
            </>
          ) : (
            <>
              <div className="rounded-md bg-muted p-3">
                <p className="font-medium">
                  {creating
                    ? l('位置为空，请设置加密密码', 'Empty destination. Set an encryption password')
                    : l('发现已有的 Clipo 同步数据', 'Found existing Clipo sync data')}
                </p>
                <p className="break-all text-muted-foreground">
                  {methods[provider]} ·{' '}
                  {fields.folder ||
                    fields.url ||
                    [fields.bucket, fields.prefix || 'Clipo/'].join('/')}
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  {l('加密密码', 'Encryption password')}
                  <Input
                    type="password"
                    autoComplete={creating ? 'new-password' : 'current-password'}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      setError('');
                    }}
                  />
                </label>
                {creating && (
                  <label className="space-y-1">
                    {l('确认加密密码', 'Confirm encryption password')}
                    <Input
                      type="password"
                      autoComplete="new-password"
                      value={repeat}
                      onChange={(e) => setRepeat(e.target.value)}
                    />
                  </label>
                )}
              </div>
              {mismatch && repeat && (
                <p role="alert" className="text-destructive">
                  {l('两次输入的密码不一致', 'Passwords do not match')}
                </p>
              )}
              <p className="text-muted-foreground">
                {creating
                  ? l(
                      '密码用于保护同步数据，无法找回。请妥善保管，其他设备需要同一密码。若已在别处开启同步，请先等待文件传输完成。',
                      'Keep this password for other devices. It protects your data and cannot be recovered. If you already set up sync elsewhere, wait for files to arrive.'
                    )
                  : l(
                      '请输入首次开启同步时设置的密码。',
                      'Enter the encryption password you set on your first device.'
                    )}
              </p>
              <div className="space-y-2 border-t pt-3">
                <p className="font-medium">{l('同步内容', 'Content')}</p>
                <p>{core}</p>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={history}
                    onChange={(e) => setHistory(e.target.checked)}
                  />
                  {historyLabel}
                  {l('（文本和图片可能包含密码）', ' (text and images may contain passwords)')}
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={chat}
                    onChange={(e) => setChat(e.target.checked)}
                  />
                  {chatLabel}
                </label>
              </div>
              <p className="text-muted-foreground">
                {l(
                  '开启后将合并并上传上述数据。连接凭证和加密密钥将存入系统钥匙串，供下次启动时自动恢复。',
                  'Enabling sync merges and uploads this content. Credentials and the encryption key are saved in the system keychain for automatic restore.'
                )}
              </p>
              <div className="flex justify-end gap-2">
                <Button type="button" size="sm" variant="outline" onClick={resetStep}>
                  {l('上一步', 'Back')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={!password || mismatch}
                  onClick={() => void run(mode)}
                >
                  {l('开启同步', 'Start sync')}
                </Button>
              </div>
            </>
          )}
        </fieldset>
      )}
      {busy ? (
        <p role="status">{l('正在处理…', 'Working…')}</p>
      ) : (
        (error || statusError || status?.error) && (
          <p role="alert" className="break-words text-destructive">
            {error || statusError || explain(status?.error ?? '')}
          </p>
        )
      )}
    </section>
  );
}
