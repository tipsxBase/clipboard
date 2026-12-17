// Adapted from Orca, MIT, Copyright (c) 2026 Lovecast Inc. See LICENSE.
import type { Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { isInTable } from '@tiptap/pm/tables';
import { captureMediaTarget } from '../editorMedia';
import { appendDetailsCommand } from '../detailsExtension';

export interface SlashQuery {
  from: number;
  to: number;
  query: string;
}

type Chain = ReturnType<Editor['chain']>;

export type MediaKind = 'link' | 'image';
interface EditCommand {
  id: string;
  label: string;
  alias: string;
  block?: boolean;
  active?: (editor: Editor) => boolean;
  apply?: (chain: Chain) => Chain;
  dialog?: MediaKind;
}

const heading = (level: 1 | 2 | 3 | 4 | 5 | 6, label: string): EditCommand => ({
  id: `h${level}`,
  label,
  alias: `h${level} heading 标题${level}`,
  block: true,
  active: (editor) => editor.isActive('heading', { level }),
  apply: (chain) => chain.setHeading({ level }),
});

const toggleHeadings = [1, 2, 3, 4, 5].map(
  (level): EditCommand => ({
    id: `toggle${level}`,
    label: `切换标题 ${level}`,
    alias: `toggle${level} toggle heading collapse 可折叠标题${level} 切换标题${level}`,
    block: true,
    apply: (chain) => appendDetailsCommand(chain, `heading-${level}`),
  })
);

const commands: EditCommand[] = [
  ...toggleHeadings,
  {
    id: 'paragraph',
    label: '普通段落',
    alias: 'paragraph text',
    block: true,
    active: (editor) => editor.isActive('paragraph'),
    apply: (chain) => chain.setParagraph(),
  },
  heading(1, '一级标题'),
  heading(2, '二级标题'),
  heading(3, '三级标题'),
  {
    id: 'bold',
    label: '粗体',
    alias: 'bold strong',
    active: (editor) => editor.isActive('bold'),
    apply: (chain) => chain.toggleBold(),
  },
  {
    id: 'italic',
    label: '斜体',
    alias: 'italic emphasis',
    active: (editor) => editor.isActive('italic'),
    apply: (chain) => chain.toggleItalic(),
  },
  {
    id: 'strike',
    label: '删除线',
    alias: 'strike strikethrough',
    active: (editor) => editor.isActive('strike'),
    apply: (chain) => chain.toggleStrike(),
  },
  {
    id: 'bullet',
    label: '项目列表',
    alias: 'bullet list',
    block: true,
    active: (editor) => editor.isActive('bulletList'),
    apply: (chain) => chain.toggleBulletList(),
  },
  {
    id: 'ordered',
    label: '编号列表',
    alias: 'ordered list',
    block: true,
    active: (editor) => editor.isActive('orderedList'),
    apply: (chain) => chain.toggleOrderedList(),
  },
  {
    id: 'task',
    label: '任务列表',
    alias: 'task todo',
    block: true,
    active: (editor) => editor.isActive('taskList'),
    apply: (chain) => chain.toggleTaskList(),
  },
  {
    id: 'quote',
    label: '引用',
    alias: 'quote',
    block: true,
    active: (editor) => editor.isActive('blockquote'),
    apply: (chain) => chain.toggleBlockquote(),
  },
  { id: 'link', label: '添加或编辑链接', alias: 'link url', dialog: 'link' },
  { id: 'image', label: '插入图片', alias: 'image', dialog: 'image' },
  heading(4, '四级标题'),
  heading(5, '五级标题'),
  heading(6, '六级标题'),
  {
    id: 'table',
    label: '表格',
    alias: 'table',
    block: true,
    apply: (chain) => chain.insertTable({ rows: 3, cols: 3 }),
  },
  {
    id: 'code',
    label: '代码块',
    alias: 'code',
    block: true,
    active: (editor) => editor.isActive('codeBlock'),
    apply: (chain) => chain.setCodeBlock(),
  },
  {
    id: 'inlineCode',
    label: '行内代码',
    alias: 'inline code',
    active: (editor) => editor.isActive('code'),
    apply: (chain) => chain.toggleCode(),
  },
  {
    id: 'mermaid',
    label: 'Mermaid 图表',
    alias: 'mermaid diagram',
    block: true,
    apply: (chain) => chain.setCodeBlock({ language: 'mermaid' }),
  },
  {
    id: 'details',
    label: '可折叠小节',
    alias: 'details collapse toggle 折叠',
    block: true,
    apply: appendDetailsCommand,
  },
  {
    id: 'divider',
    label: '分隔线',
    alias: 'divider',
    block: true,
    apply: (chain) => chain.setHorizontalRule(),
  },
];

export const richCommands = new Map(commands.map((command) => [command.id, command]));

export function readSlashQuery(editor: Editor): SlashQuery | null {
  const { $from, empty, from } = editor.state.selection;
  if (
    !empty ||
    !$from.parent.isTextblock ||
    $from.parent.type.spec.code ||
    $from.parent.type.name === 'detailsSummary' ||
    editor.isActive('code') ||
    editor.isActive('table')
  ) {
    return null;
  }
  const before = $from.parent.textBetween(
    Math.max(0, $from.parentOffset - 66),
    $from.parentOffset,
    '\0',
    '\0'
  );
  const match = /(?:^|\s)\/([\p{L}\p{M}\p{N}-]{0,64})$/u.exec(before);
  return match
    ? { from: from - match[1].length - 1, to: from, query: match[1].toLowerCase() }
    : null;
}

const slashCatalog = [
  { group: '标题', ids: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] },
  { group: '可折叠标题', ids: toggleHeadings.map(({ id }) => id) },
  { group: '基本块', ids: ['paragraph', 'details', 'quote', 'divider'] },
  { group: '列表', ids: ['bullet', 'ordered', 'task'] },
  { group: '插入内容', ids: ['table', 'code', 'mermaid', 'link', 'image'] },
  { group: '文字格式', ids: ['bold', 'italic', 'strike', 'inlineCode'] },
].flatMap(({ group, ids }) =>
  ids.map((id) => {
    const command = richCommands.get(id)!;
    const label = group === '标题' ? `标题 ${id.slice(1)}` : command.label;
    return {
      ...command,
      group,
      label,
      search: `${command.label} ${command.alias} ${group}`.toLowerCase(),
    };
  })
);

export function slashMatches({ query }: Pick<SlashQuery, 'query'>) {
  const term = query.toLowerCase().replace(/\s+/g, '');
  return slashCatalog.filter(({ search }) => search.includes(term));
}

export function canRunRichCommand(editor: Editor, id: string, query?: SlashQuery): boolean {
  const command = richCommands.get(id);
  if (!command || editor.isDestroyed || !editor.isEditable || editor.view.composing) return false;
  if (command.block) {
    const { doc, selection } = editor.state;
    let touchesTable = isInTable(editor.state);
    if (!selection.empty) {
      doc.nodesBetween(selection.from, selection.to, (node) => {
        if (node.type.spec.tableRole === 'table') touchesTable = true;
        return !touchesTable;
      });
    }
    if (touchesTable || (!selection.empty && (id === 'table' || id === 'divider'))) return false;
  }
  if (
    query &&
    (query.from < 0 ||
      query.to > editor.state.doc.content.size ||
      editor.state.doc.textBetween(query.from, query.to).toLowerCase() !== `/${query.query}`)
  )
    return false;
  if (command.dialog) return captureMediaTarget(editor, command.dialog, query) !== null;
  if (!command.apply) return false;
  const chain = editor.can().chain();
  return command.apply(query ? chain.deleteRange(query) : chain).run();
}

export function runRichCommand(editor: Editor, id: string, query?: SlashQuery): boolean {
  const apply = richCommands.get(id)?.apply;
  if (!apply || !canRunRichCommand(editor, id, query)) return false;
  const chain = editor.chain().focus();
  if (query)
    chain
      .command(({ tr }) => {
        closeHistory(tr);
        return true;
      })
      .deleteRange(query);
  return apply(chain).run();
}
