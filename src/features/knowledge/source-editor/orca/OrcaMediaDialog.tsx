import { useId, useState, type FormEvent } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import type { Editor } from '@tiptap/core';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { applyLink, insertImage, mediaTargetIsCurrent, type MediaTarget } from './editorMedia';
import type { MediaKind } from './upstream/slashCommands';
import { describeEditorImage, editorImageTypes, saveEditorImage } from './editorImageFiles';

export function OrcaMediaDialog({
  editor,
  kind,
  target,
  onClose,
}: {
  editor: Editor;
  kind: MediaKind;
  target: MediaTarget;
  onClose: () => void;
}) {
  const id = useId();
  const [address, setAddress] = useState(target.href);
  const [label, setLabel] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const image = kind === 'image';
  const usesSelection = target.from !== target.to && !target.replacingQuery;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setError('');
    if (!mediaTargetIsCurrent(editor, target)) {
      setError('编辑位置已变化，请取消后重新选择。');
      return;
    }
    if (!image) {
      if (applyLink(editor, target, address, label)) onClose();
      else setError('请输入有效的网页、邮件或相对链接地址。');
      return;
    }
    let source = address;
    let alt = label;
    if (file) {
      const description = describeEditorImage(file);
      if (!description) {
        setError('请选择不超过 10 MB 的 PNG、JPEG、GIF、WebP 或 BMP 图片。');
        return;
      }
      setBusy(true);
      try {
        const isCurrent = () => mediaTargetIsCurrent(editor, target);
        const uploaded = await saveEditorImage(file, description.extension, isCurrent);
        if (!uploaded || !isCurrent()) {
          setError('编辑位置已变化，请取消后重新选择。');
          return;
        }
        source = uploaded;
        alt ||= description.alt;
      } catch {
        setError('本地图片保存失败，请重试或使用图片地址。');
        return;
      } finally {
        setBusy(false);
      }
    }
    if (insertImage(editor, target, source, alt)) onClose();
    else setError('无法在原位置插入图片，请检查地址或重新选择位置。');
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        className="sm:max-w-md"
        showCloseButton={!busy}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!editor.isDestroyed) editor.commands.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{image ? '插入图片' : target.href ? '编辑链接' : '添加链接'}</DialogTitle>
          <DialogDescription>
            {image
              ? '插入到光标处。选择的本地图片会保存在 Clipo 的图片目录。'
              : usesSelection
                ? '链接会应用到当前选区，保留原来的文字和格式。'
                : '输入地址，也可以为链接填写显示文字。'}
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(event) => void submit(event)}>
          {image && isTauri() && (
            <div className="grid gap-1.5">
              <label htmlFor={`${id}-file`}>本地图片</label>
              <Input
                id={`${id}-file`}
                type="file"
                disabled={busy}
                accept={editorImageTypes}
                onChange={(event) => {
                  setFile(event.target.files?.[0] ?? null);
                  setError('');
                }}
              />
            </div>
          )}
          <div className="grid gap-1.5">
            <label htmlFor={`${id}-address`}>{image ? '图片地址' : '链接地址'}</label>
            <Input
              id={`${id}-address`}
              required={!file}
              disabled={busy || !!file}
              value={address}
              onChange={(event) => {
                setAddress(event.target.value);
                setError('');
              }}
              spellCheck={false}
              placeholder={image ? '/tauri.svg' : 'https://example.com'}
            />
          </div>
          {(image || !usesSelection) && (
            <div className="grid gap-1.5">
              <label htmlFor={`${id}-label`}>
                {image ? '图片说明（可选）' : '显示文字（可选）'}
              </label>
              <Input
                id={`${id}-label`}
                disabled={busy}
                value={label}
                onChange={(event) => setLabel(event.target.value)}
              />
            </div>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            {!image && target.href && (
              <Button
                type="button"
                variant="ghost"
                className="mr-auto"
                onClick={() => {
                  if (applyLink(editor, target, null)) onClose();
                  else setError('编辑位置已变化，请取消后重新选择。');
                }}
              >
                移除链接
              </Button>
            )}
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? '正在保存…' : image ? '插入图片' : '保存链接'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
