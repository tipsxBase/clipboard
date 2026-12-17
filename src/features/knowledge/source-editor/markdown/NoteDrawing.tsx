import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useEditorState } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import {
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu';
import { Network, PencilRuler } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { pluginStores } from '@/features/plugins/pluginStore';
import type { EditorPlugin } from '@/features/workspace/boardSession';
import type { Summary } from '@/features/workspace/collection';
import { applyDrawing, drawingTarget, mediaTargetIsCurrent, type MediaTarget } from './editorMedia';

type Source =
  | { kind: 'new'; plugin: EditorPlugin }
  | { kind: 'copy'; plugin: EditorPlugin; key: string }
  | { kind: 'image'; src: string };
const names = { canvas: 'Excalidraw', drawio: 'Draw.io' };
type Request = { target: MediaTarget } & (
  | { source: Source; picker?: never }
  | { source?: never; picker: EditorPlugin }
);

export function useNoteDrawing(editor: Editor, onActive?: (active: boolean) => void) {
  const canvas = pluginStores.canvas((s) => s.status === 'enabled');
  const drawio = pluginStores.drawio((s) => s.status === 'enabled');
  const [request, setRequest] = useState<Request>();
  const active = !!request?.source;
  useLayoutEffect(() => {
    if (!active) return;
    onActive?.(true);
    return () => onActive?.(false);
  }, [active, onActive]);
  const [copies, setCopies] = useState<Summary[]>();
  const picker = request?.picker;
  const [error, setError] = useState(false);
  const enabled = (Object.keys(names) as EditorPlugin[]).filter((k) =>
    k === 'canvas' ? canvas : drawio
  );
  const canInsert = useEditorState({
    editor,
    selector: ({ editor }) => drawingTarget(editor)?.href === '',
  });
  useEffect(() => {
    if (active || (!canvas && !drawio)) return;
    const dom = editor.view.dom;
    function activate(event: MouseEvent | KeyboardEvent) {
      if (
        event instanceof KeyboardEvent &&
        (event.key !== 'Enter' || event.isComposing || editor.state.selection.empty)
      )
        return;
      const img = event.target;
      let pos: number | undefined;
      if (event instanceof MouseEvent) {
        if (!(img instanceof HTMLImageElement)) return;
        pos = editor.view.posAtDOM(img, 0);
      }
      const target = drawingTarget(editor, pos);
      if (!target?.href) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setRequest({ target, source: { kind: 'image', src: target.href } });
    }
    dom.addEventListener('dblclick', activate, true);
    dom.addEventListener('keydown', activate, true);
    return () => {
      dom.removeEventListener('dblclick', activate, true);
      dom.removeEventListener('keydown', activate, true);
    };
  }, [editor, canvas, drawio, active]);

  useEffect(() => {
    if (!picker) return;
    let alive = true;
    setCopies(undefined);
    setError(false);
    void invoke<Summary[]>('drawing_list', { plugin: picker })
      .then((rows) => {
        if (alive) setCopies(rows);
      })
      .catch(() => {
        if (alive) setError(true);
      });
    return () => {
      alive = false;
    };
  }, [picker]);
  const close = () => {
    setRequest(undefined);
    if (!editor.isDestroyed) editor.commands.focus(undefined, { scrollIntoView: false });
  };
  const available = enabled.length > 0 && (!picker || enabled.includes(picker));
  useEffect(() => {
    if (!available) setRequest(undefined);
  }, [available]);
  function select(plugin: EditorPlugin, copy: boolean, selected: () => void) {
    const target = drawingTarget(editor);
    if (active || !target || target.href || !enabled.includes(plugin)) return;
    selected();
    if (copy) {
      setCopies(undefined);
      setError(false);
      setRequest({ target, picker: plugin });
    } else setRequest({ target, source: { kind: 'new', plugin } });
  }
  const items = (selected: () => void) =>
    enabled.map((plugin) => {
      const Icon = plugin === 'canvas' ? PencilRuler : Network;
      return (
        <DropdownMenuSub key={plugin}>
          <DropdownMenuSubTrigger
            disabled={active || !canInsert}
            className="data-[disabled]:opacity-50"
            title={
              active ? '请先完成或取消当前绘图' : !canInsert ? '请将光标移到正文空段落' : undefined
            }
          >
            <Icon aria-hidden="true" className="mr-2 size-4" />
            {names[plugin]}
          </DropdownMenuSubTrigger>
          <DropdownMenuPortal>
            <DropdownMenuSubContent>
              <DropdownMenuItem onSelect={() => select(plugin, false, selected)}>
                新建
              </DropdownMenuItem>
              <DropdownMenuItem
                aria-haspopup="dialog"
                onSelect={() => select(plugin, true, selected)}
              >
                插入已有
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>
      );
    });
  const content = available && (
    <>
      {picker && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) close();
          }}
        >
          <DialogContent className="w-sm" onCloseAutoFocus={(e) => e.preventDefault()}>
            <DialogTitle>插入已有 {names[picker]} 画稿</DialogTitle>
            <DialogDescription>选择一张画稿插入副本，工作区原稿保持不变。</DialogDescription>
            <div className="max-h-[35vh] overflow-auto border-t pt-2">
              <p className="text-xs text-muted-foreground">
                {error ? '读取失败' : !copies ? '加载中…' : copies.length ? '选择画稿' : '暂无画稿'}
              </p>
              {copies?.map((row) => (
                <button
                  key={row.key}
                  className="block w-full truncate rounded p-2 text-left hover:bg-muted"
                  onClick={() =>
                    setRequest({
                      target: request.target,
                      source: { kind: 'copy', plugin: picker, key: row.key },
                    })
                  }
                >
                  {row.summary}
                </button>
              ))}
            </div>
          </DialogContent>
        </Dialog>
      )}
      {request?.source && (
        <DrawingSurface
          editor={editor}
          target={request.target}
          source={request.source}
          close={close}
        />
      )}
    </>
  );
  return { items, content };
}

// Map the paragraph through edits without placing a placeholder in the Markdown.
const anchorKey = new PluginKey<MediaTarget | null>('drawing-anchor');
function DrawingSurface({
  editor,
  target,
  source,
  close,
}: {
  editor: Editor;
  target: MediaTarget;
  source: Source;
  close: () => void;
}) {
  const container =
    editor.view.dom.closest<HTMLElement>('.clipo-rich-surface') ?? editor.view.dom.parentElement!;
  const [collapsed, setCollapsed] = useState(false);
  const surface = useRef<HTMLDivElement>(null);
  const session = useRef<string | undefined>(undefined);
  const sequence = useRef(0);
  const [plugin, setPlugin] = useState<EditorPlugin>();
  const [expanded, setExpanded] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const live = useRef(false);
  useLayoutEffect(() => {
    editor.registerPlugin(
      new Plugin<MediaTarget | null>({
        key: anchorKey,
        state: {
          init: () => target,
          apply(tr, previous) {
            if (!previous || !tr.docChanged) return previous;
            if (previous.doc !== tr.before) return null;
            const mapped = tr.mapping.mapResult(previous.from - 1, 1);
            if (mapped.deleted || tr.doc.resolve(mapped.pos).depth !== 0) return null;
            const paragraph = tr.doc.nodeAt(mapped.pos);
            if (paragraph?.type.name !== 'paragraph') return null;
            if (previous.href && !paragraph.eq(previous.doc.nodeAt(previous.from - 1)!))
              return null;
            const from = mapped.pos + 1;
            return { ...previous, doc: tr.doc, from, to: from + (previous.href ? 1 : 0) };
          },
        },
        props: {
          decorations(state) {
            const current = anchorKey.getState(state);
            if (!current) return null;
            const start = current.from - 1;
            return DecorationSet.create(state.doc, [
              Decoration.node(start, start + state.doc.nodeAt(start)!.nodeSize, {
                class: 'clipo-drawing-anchor',
              }),
            ]);
          },
        },
      })
    );
    return () => {
      if (!editor.isDestroyed) editor.unregisterPlugin(anchorKey);
    };
  }, [editor, target]);
  useEffect(() => {
    live.current = true;
    let disposed = false;
    const id = crypto.randomUUID();
    session.current = id;
    const release = () => {
      void invoke('board_close', { id }).catch(console.error);
    };
    // Defer opening to avoid creating a native view for a discarded StrictMode mount.
    queueMicrotask(() => {
      if (disposed) return;
      void invoke<string>('drawing_open', { id, source })
        .then((namespace) => {
          if (disposed) {
            release();
            return;
          }
          setPlugin(namespace === 'clipo.drawio' ? 'drawio' : 'canvas');
          setReady(true);
        })
        .catch(() => {
          if (!disposed) setError('无法打开绘图。请确认图片包含可编辑场景，且对应插件已启用。');
        });
    });
    return () => {
      disposed = true;
      live.current = false;
      session.current = undefined;
      release();
    };
  }, [source]);
  useEffect(() => {
    if (!ready || !plugin) return;
    const id = session.current!;
    const node = surface.current!;

    let previous: string | undefined;
    const update = () => {
      const r = node.getBoundingClientRect();
      const x = Math.ceil(r.left),
        y = Math.ceil(r.top);
      const width = Math.floor(r.right) - x,
        height = Math.floor(r.bottom) - y;
      const hidden =
        collapsed ||
        !!document.querySelector(
          '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-board-blocked="true"]'
        ) ||
        discard ||
        document.hidden ||
        width <= 0 ||
        height <= 0 ||
        x < 0 ||
        y < 0 ||
        r.bottom > innerHeight ||
        r.right > innerWidth;
      const bounds = hidden ? null : { x, y, width, height };
      const key = JSON.stringify(bounds);
      if (previous === key) return;
      previous = key;
      void invoke('board_layout', {
        id,
        sequence: ++sequence.current,
        bounds,
      }).catch(() => {
        if (live.current) setError('绘图视图已失效，请关闭后重试。');
      });
    };
    const observer = new ResizeObserver(update);
    observer.observe(node);
    const move = new MutationObserver(update);
    move.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['role', 'data-board-blocked', 'hidden', 'data-state'],
    });
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    window.addEventListener('transitionend', update);
    document.addEventListener('visibilitychange', update);
    const stop = pluginStores[plugin].subscribe((s) => {
      if (s.status !== 'enabled') setError('插件已停用。');
    });
    update();
    return () => {
      observer.disconnect();
      move.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('transitionend', update);
      stop();
      document.removeEventListener('visibilitychange', update);
    };
  }, [ready, plugin, discard, collapsed, expanded]);
  async function finish() {
    if (busy || !plugin) return;
    const current = anchorKey.getState(editor.state);
    if (!current || !mediaTargetIsCurrent(editor, current)) {
      setError('笔记已变化，无法替换原图。');
      return;
    }
    setBusy(true);
    try {
      const path = await invoke<string>('drawing_finish', { id: session.current });
      if (!live.current) return;
      const mapped = anchorKey.getState(editor.state);
      if (
        !mapped ||
        pluginStores[plugin].getState().status !== 'enabled' ||
        !applyDrawing(editor, mapped, convertFileSrc(path), names[plugin])
      ) {
        setError('笔记已变化或无法无损插入，原文未改动。');
        return;
      }
      close();
    } catch {
      if (live.current) setError('绘图保存失败，请检查画布内容、大小和权限后重试。');
    } finally {
      if (live.current) setBusy(false);
    }
  }
  const cancel = () => {
    if (!busy) {
      if (ready) {
        setCollapsed(false);
        setDiscard(true);
      } else close();
    }
  };
  return createPortal(
    <section
      aria-label="编辑绘图"
      className="flex min-h-0 shrink-0 flex-col overflow-hidden border-t bg-background text-foreground"
      style={{ height: collapsed ? 'auto' : expanded ? '82%' : '56%' }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          if (discard) setDiscard(false);
          else setCollapsed(true);
        }
        if ((e.metaKey || e.ctrlKey) && e.key === 's') {
          e.preventDefault();
          if (ready && !discard) void finish();
        }
      }}
    >
      <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1 text-sm">
        <strong className="mr-auto">{plugin ? names[plugin] : '绘图'}</strong>
        <Button
          size="sm"
          variant="ghost"
          disabled={discard}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}
        >
          {collapsed ? '继续绘图' : '收起'}
        </Button>
        {!collapsed && (
          <Button size="sm" variant="ghost" onClick={() => setExpanded(!expanded)}>
            {expanded ? '返回正文' : '展开'}
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy} onClick={cancel}>
          取消
        </Button>
        <Button size="sm" disabled={!ready || busy || discard} onClick={() => void finish()}>
          {busy ? '处理中…' : '完成'}
        </Button>
      </div>
      {error && (
        <p role="alert" className="p-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <div
        ref={surface}
        style={{ display: collapsed ? 'none' : undefined }}
        className="grid min-h-0 flex-1 place-content-center gap-2 text-sm"
      >
        {discard ? (
          <>
            <p>放弃本次绘图修改？原稿将保留。</p>
            <Button onClick={() => setDiscard(false)}>继续编辑</Button>
            <Button variant="outline" onClick={close}>
              放弃修改
            </Button>
          </>
        ) : !ready && !error ? (
          '加载中…'
        ) : null}
      </div>
      <p hidden={collapsed} className="shrink-0 border-t px-3 py-1 text-xs text-muted-foreground">
        完成后仅修改草稿。导出或同步 PNG 时会包含可编辑场景。
      </p>
    </section>,
    container
  );
}
