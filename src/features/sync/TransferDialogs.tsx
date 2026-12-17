import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { ArrowRightLeft, MessagesSquare } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
} from '@/components/ui/dialog';

function useLabel() {
  const { i18n } = useTranslation();
  return (zh: string, en: string) => (i18n?.language?.startsWith('zh') ? zh : en);
}
type Report = { files: string[]; warnings: string[] };
export function MarkdownDialog({
  article,
  group,
  refresh,
  dirty,
}: {
  article?: number;
  group?: number | null;
  refresh: () => void;
  dirty: boolean;
}) {
  const l = useLabel();
  const [keep, setKeep] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, say] = useState('');
  const [groups, setGroups] = useState<{ id: number; name: string }[]>([]);
  const [selected, choose] = useState<number>();
  const run = async (action: string, single = false) => {
    setBusy(true);
    say('');
    try {
      const r = await invoke<Report | null>('markdown_transfer', {
        action,
        article: single ? article : null,
        group: selected,
        keep,
      });
      if (!r) return;
      const preview = action === 'file' || action === 'directory';
      setPending(preview && r.files.length > 0);
      say(
        [
          l(preview ? '预览' : '完成', preview ? 'Preview' : 'Completed') + ' · ' + r.files.length,
          ...r.files,
          ...r.warnings,
        ].join('\n')
      );
      if (action === 'import') refresh();
    } catch (e) {
      say(String(e));
      setPending(false);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) {
          choose(group ?? undefined);
          void invoke<typeof groups>('get_knowledge_groups')
            .then(setGroups)
            .catch((e) => say(String(e)));
        } else {
          if (pending)
            void invoke('markdown_transfer', { action: 'cancel', keep: false }).catch(() => {});
          setPending(false);
          say('');
        }
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          title={l('Markdown 导入导出', 'Markdown import and export')}
          aria-label={l('Markdown 导入导出', 'Markdown import and export')}
        >
          <ArrowRightLeft />
        </Button>
      </DialogTrigger>
      <DialogContent className="w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogTitle>Markdown</DialogTitle>
        <DialogDescription>
          {l(
            '导出的是明文文件。导入后，已启用的同步会传播这些文章。',
            'Exports are plaintext. Imported articles participate in enabled sync.'
          )}
        </DialogDescription>
        <fieldset className="min-w-0 space-y-4 text-sm" disabled={busy}>
          <label className="flex gap-2">
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
            {l('同名时保留两份（默认跳过）', 'Keep both on conflict (skip by default)')}
          </label>
          {pending ? (
            <Button onClick={() => void run('import')}>
              {l('确认导入', 'Import listed files')}
            </Button>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void run('file')}>{l('导入文件', 'Import file')}</Button>
                <Button variant="outline" onClick={() => void run('directory')}>
                  {l('导入目录', 'Import folder')}
                </Button>
              </div>
              <div className="flex flex-wrap gap-2">
                <select
                  className="min-w-0 flex-auto basis-32 rounded border bg-background p-1"
                  value={selected ?? ''}
                  aria-label={l('分组', 'Group')}
                  onChange={(e) => choose(Number(e.target.value))}
                >
                  <option value="">{l('选择分组', 'Choose group')}</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
                <Button
                  variant="outline"
                  disabled={!selected || dirty}
                  onClick={() => void run('export')}
                >
                  {l('导出分组', 'Export group')}
                </Button>
                <Button
                  variant="outline"
                  disabled={!article || dirty}
                  onClick={() => void run('export', true)}
                >
                  {l('导出当前文章', 'Export article')}
                </Button>
              </div>
              {dirty && <p>{l('请先保存草稿。', 'Save your draft before exporting.')}</p>}
            </>
          )}
        </fieldset>
        <p role="status" className="max-h-48 overflow-auto whitespace-pre-wrap break-all text-sm">
          {busy ? l('处理中…', 'Working…') : message}
        </p>
      </DialogContent>
    </Dialog>
  );
}
type Transcript = {
  title: string;
  archived: boolean;
  messages: { role: string; text: string; id: string }[];
};
export function SyncedChats({ busy, resume }: { busy: boolean; resume: (text: string) => void }) {
  const l = useLabel();
  const [open, toggle] = useState(false);
  const [items, setItems] = useState<Transcript[]>([]);
  const [selected, setSelected] = useState<Transcript>();
  const [error, fail] = useState('');
  const title = l('同步会话', 'Synced chats');
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        toggle(v);
        setSelected(undefined);
        setItems([]);
        fail('');
        if (v)
          void invoke<Transcript[]>('received_chats')
            .then(setItems)
            .catch((e) => fail(String(e)));
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon-sm" disabled={busy} title={title} aria-label={title}>
          <MessagesSquare />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          {l(
            '继续时将下方正文追加到新会话草稿，检查后再发送。',
            'Continue adds this transcript to a new draft for review before sending.'
          )}
        </DialogDescription>
        <div className="max-h-[52vh] space-y-3 overflow-auto text-sm">
          {selected
            ? selected.messages.map((m) => (
                <p key={m.id} className="whitespace-pre-wrap break-words">
                  <strong>{m.role}</strong> {m.text}
                </p>
              ))
            : items.length
              ? items.map((s, i) => (
                  <Button
                    variant="outline"
                    className="w-full justify-start truncate"
                    key={i}
                    onClick={() => setSelected(s)}
                  >
                    {s.archived ? '✓ ' : ''}
                    {s.title || l('无标题', 'Untitled')}
                  </Button>
                ))
              : error || l('暂无其他设备的会话', 'No chats from other devices')}
        </div>
        {selected && (
          <Button
            disabled={busy}
            onClick={() => {
              resume(
                [selected.title, ...selected.messages.map((m) => m.role + ': ' + m.text)].join(
                  '\n\n'
                )
              );
              toggle(false);
            }}
          >
            {l('在新会话中继续', 'Continue in a new chat')}
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}
