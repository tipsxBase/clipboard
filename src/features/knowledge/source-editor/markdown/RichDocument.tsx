import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useEditor, useEditorState } from '@tiptap/react';
import type { Editor, JSONContent } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import { Slice } from '@tiptap/pm/model';
import type { EditorProps } from '@tiptap/pm/view';
import { isInTable, selectionCell } from '@tiptap/pm/tables';
import { navigateToHeadingAnchor } from '../documentAnchors';
import { bindEditorLinks } from '../editorLinks';
import DOMPurify from 'dompurify';
import { Button } from '@/components/ui/button';
import { createMarkdownExtensions, type MarkdownCodec } from './createMarkdownExtensions';
import { getRichSnapshot, type RichSnapshotReader } from './draftSnapshot';
import {
  captureMediaTarget,
  insertImages,
  mediaTargetIsCurrent,
  type MediaTarget,
} from './editorMedia';
import { richSelection, type CaptureSelection } from '@/features/plugins/selection';
import { useClipboardImagePaste } from './useClipboardImagePaste';
import { codeBlockNodeView } from './mermaidNodeView';
import { MediaDialog } from './MediaDialog';
import { EditorToolbar } from './EditorToolbar';
import {
  canRunRichCommand,
  readSlashQuery,
  richCommands,
  runRichCommand,
  slashMatches,
  type MediaKind,
  type SlashQuery,
} from './upstream/slashCommands';
import { handleTableKey, isImeOwnedKey } from './upstream/tableKeyboard';

import { SlashMenu, type SlashMenuState as Menu } from './SlashMenu';

function markdownClipboardParser(codec: MarkdownCodec): EditorProps['clipboardTextParser'] {
  const parse: (
    ...args: Parameters<NonNullable<EditorProps['clipboardTextParser']>>
  ) => Slice | undefined = (text, _context, plain, view) => {
    if (plain || !text.trim()) return undefined;
    try {
      const parsed = codec.parse(text);
      let formatted = false;
      parsed.descendants((node) => {
        if (node.marks.length || (node.type.name !== 'paragraph' && !node.isText)) {
          formatted = true;
        }
      });
      if (!formatted) return undefined;

      const document = view.state.schema.nodeFromJSON(parsed.toJSON());
      const paragraph = document.childCount === 1 ? document.firstChild : null;
      // A lone formatted paragraph can be pasted inline. Keep block boundaries for headings,
      // lists, tables, and multi-block snippets.
      return new Slice(
        paragraph?.type.name === 'paragraph' ? paragraph.content : document.content,
        0,
        0
      );
    } catch {
      // Preserve the clipboard text when the source-only Markdown parser rejects a construct.
      return undefined;
    }
  };
  // ProseMirror falls back to its default text parser for undefined, although its type only lists Slice.
  return parse as EditorProps['clipboardTextParser'];
}

interface Props {
  initialDocument: JSONContent;
  codec: MarkdownCodec;
  editable?: boolean;
  modeControls?: ReactNode;
  onDrawingChange?: (active: boolean) => void;
  onChange?: () => void;
  onNotice?: (notice?: string) => void;
  onOpenWikiLink: (target: string) => void;
  registerSelection?: (capture: CaptureSelection | null) => void;
  registerFlush: (getSnapshot: RichSnapshotReader | null) => void;
}

export function RichDocument({
  initialDocument,
  codec,
  editable = true,
  modeControls,
  onDrawingChange,
  onChange,
  onNotice,
  onOpenWikiLink,
  registerSelection,
  registerFlush,
}: Props) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const documentHost = useRef<HTMLDivElement>(null);
  const dismissed = useRef<string>(null);
  const menuRef = useRef<Menu>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [media, setMedia] = useState<{ kind: MediaKind; target: MediaTarget } | null>(null);
  const [toolbarReady, setToolbarReady] = useState(false);
  const [extensions] = useState(() => createMarkdownExtensions(true, codeBlockNodeView));
  const { handleImagePaste, pending: pastePending } = useClipboardImagePaste(onNotice);

  // All node views here are native DOM views. Mount the initial ProseMirror view into
  // its final host instead of moving it and rebuilding node views for React portals.
  const mountDocument = useCallback((element: HTMLElement) => {
    documentHost.current?.appendChild(element);
  }, []);

  const updateMenu = useCallback((next: Menu | null) => {
    menuRef.current = next;
    setMenu(next);
  }, []);

  const syncMenu = useCallback(
    (editor: Editor) => {
      const query = readSlashQuery(editor);
      if (!query || !viewportRef.current || !editor.isFocused || editor.view.composing) {
        if (!query) dismissed.current = null;
        updateMenu(null);
        return;
      }
      if (
        `${query.from}:${query.query}` === dismissed.current ||
        slashMatches(query).length === 0
      ) {
        updateMenu(null);
        return;
      }
      const current = menuRef.current;
      const selected =
        current?.from === query.from && current.query === query.query ? current.selected : 0;
      updateMenu({ ...query, filter: query.query, selected });
    },
    [updateMenu]
  );

  const execute = (editor: Editor, id: string, query?: SlashQuery) => {
    const kind = richCommands.get(id)?.dialog;
    if (!kind) return runRichCommand(editor, id, query);
    if (!canRunRichCommand(editor, id, query)) return false;
    const target = captureMediaTarget(editor, kind, query);
    if (!target) return false;
    if (query) dismissed.current = `${query.from}:${query.query}`;
    setMedia({ kind, target });
    return true;
  };

  const closeMenu = useCallback(() => updateMenu(null), [updateMenu]);

  const handleMenuKey = (editor: Editor, key: string) => {
    const current = menuRef.current;
    if (!current) return false;
    if (key === 'Escape') {
      dismissed.current = `${current.from}:${current.query}`;
      closeMenu();
      return true;
    }
    const matches = slashMatches({ query: current.filter });
    if (!matches.length) return false;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      const delta = key === 'ArrowDown' ? 1 : -1;
      updateMenu({
        ...current,
        selected: (current.selected + delta + matches.length) % matches.length,
      });
      return true;
    }
    if (key === 'Enter' && matches[current.selected]) {
      if (execute(editor, matches[current.selected].id, current)) closeMenu();
      return true;
    }
    return false;
  };

  const editor: Editor | null = useEditor({
    element: mountDocument,
    extensions,
    content: initialDocument,
    immediatelyRender: false,
    editable,
    onCreate: () => setToolbarReady(true),
    editorProps: {
      attributes: { class: 'clipo-editor', 'aria-label': 'Markdown 排版编辑器' },
      transformPastedHTML: (html) => DOMPurify.sanitize(html, { USE_PROFILES: { html: true } }),
      clipboardTextParser: markdownClipboardParser(codec),
      handleDOMEvents: {
        paste: (_view, event) => {
          if (!editor?.isEditable || event.defaultPrevented) return false;
          return handleImagePaste(event, () => {
            const target = captureMediaTarget(editor, 'image');
            return target
              ? {
                  isCurrent: () => mediaTargetIsCurrent(editor, target),
                  insert: (images) => insertImages(editor, target, images),
                }
              : null;
          });
        },
        // Stop ProseMirror's shortcut pipeline without preventing the browser's IME default.
        keydown: (view, event) => isImeOwnedKey(event, view),
      },
      handleClick: (view, _pos, event) => {
        const target =
          event.target instanceof Element &&
          event.target.closest<HTMLElement>('[data-wiki-target]')?.dataset.wikiTarget;
        if (target && (!view.editable || event.metaKey || event.ctrlKey)) {
          onOpenWikiLink(target);
          return true;
        }
        return false;
      },
      handleKeyDown: (_view, event) => {
        if (!editor || !editor.isEditable) return false;
        if (!event.metaKey && !event.ctrlKey && !event.altKey && handleMenuKey(editor, event.key))
          return true;
        if (
          (event.metaKey || event.ctrlKey) &&
          !event.altKey &&
          !event.shiftKey &&
          event.key.toLowerCase() === 'k'
        ) {
          return execute(editor, 'link');
        }
        const { selection } = editor.state;
        if (
          event.key === 'Enter' &&
          selection instanceof NodeSelection &&
          selection.node.type.name === 'wikiLink'
        ) {
          onOpenWikiLink(String(selection.node.attrs.target));
          return true;
        }
        return handleTableKey(editor, event);
      },
    },
    onUpdate: ({ editor }) => {
      onChange?.();
      syncMenu(editor);
    },
    onSelectionUpdate: ({ editor }) => syncMenu(editor),
    onBlur: ({ event }) => {
      if (
        event.relatedTarget instanceof Element &&
        event.relatedTarget.closest('.clipo-slash-menu')
      )
        return;
      closeMenu();
    },
  });

  useEffect(() => {
    editor?.setEditable(editable, false);
    if (!editor || !viewportRef.current?.parentElement) return;
    return bindEditorLinks(
      editor.view.dom,
      viewportRef.current.parentElement,
      () => editor.isEditable,
      (message) => onNotice?.(message),
      (href) => navigateToHeadingAnchor(editor.view, href)
    );
  }, [editor, editable, onNotice]);

  useEffect(() => {
    if (!editor) return;
    registerSelection?.(() => richSelection(editor, () => pastePending.current));
    const loadedDocument = editor.state.doc;
    registerFlush((loadedCanonical) => {
      if (editor.isDestroyed || editor.view.composing || pastePending.current) return null;
      if (loadedCanonical !== undefined && editor.state.doc.eq(loadedDocument)) {
        // Nothing is being serialized or overwritten: the caller can retain the exact source.
        return { canonical: loadedCanonical, lossless: true };
      }
      return getRichSnapshot(editor, codec);
    });
    return () => {
      registerSelection?.(null);
      registerFlush(null);
    };
  }, [editor, codec, registerFlush, registerSelection, pastePending]);

  const toolbar = useEditorState({
    editor,
    selector: ({ editor }) => ({
      table: editor ? isInTable(editor.state) : false,
      header:
        editor && isInTable(editor.state)
          ? selectionCell(editor.state).nodeAfter?.type.spec.tableRole === 'header_cell'
          : false,
    }),
  });
  const preserveFocus = (event: React.MouseEvent) => event.preventDefault();

  return (
    <div className="clipo-rich-surface">
      {(editable || modeControls) && (
        <div
          className="clipo-document-tools"
          role={editable ? 'group' : undefined}
          aria-label={editable ? '编辑工具' : undefined}
          aria-busy={editable && !toolbarReady ? true : undefined}
        >
          {editable && toolbarReady && editor && (
            <EditorToolbar
              editor={editor}
              onDrawingChange={onDrawingChange}
              onCommand={(id) => execute(editor, id)}
            />
          )}
          {modeControls}
        </div>
      )}
      {editable && editor && toolbar?.table && (
        <div className="clipo-table-tools" role="group" aria-label="表格操作">
          {(
            [
              ['向上插行', 'addRowBefore', toolbar.header],
              ['向下插行', 'addRowAfter', false],
              ['删除行', 'deleteRow', toolbar.header],
              ['向左插列', 'addColumnBefore', false],
              ['向右插列', 'addColumnAfter', false],
              ['删除列', 'deleteColumn', false],
              ['删除表格', 'deleteTable', false],
            ] as const
          ).map(([label, command, disabled]) => (
            <Button
              key={command}
              variant="ghost"
              size="sm"
              disabled={!!disabled || !editor.can()[command]()}
              onMouseDown={preserveFocus}
              onClick={() => editor.chain().focus()[command]().run()}
            >
              {label}
            </Button>
          ))}
          <span className="clipo-editor-hint">Tab 横移 · Enter 下移</span>
        </div>
      )}
      <div className="clipo-document-viewport">
        <div className="knowledge-markdown-scroll" ref={viewportRef}>
          <div className="clipo-rich-document">
            <div ref={documentHost} />
          </div>
        </div>
        {menu && editor && (
          <SlashMenu
            editor={editor}
            viewport={viewportRef}
            menu={menu}
            onClose={closeMenu}
            onFilter={(filter) => updateMenu({ ...menu, filter, selected: 0 })}
            onKey={(key) => handleMenuKey(editor, key)}
            onChoose={(id) => {
              if (execute(editor, id, menu)) closeMenu();
            }}
          />
        )}
      </div>
      {media && editor && (
        <MediaDialog
          editor={editor}
          kind={media.kind}
          target={media.target}
          onClose={() => setMedia(null)}
        />
      )}
    </div>
  );
}
