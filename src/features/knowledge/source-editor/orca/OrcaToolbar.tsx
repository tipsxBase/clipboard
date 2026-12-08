import { useLayoutEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { useEditorState } from '@tiptap/react';
import {
  Bold,
  Code2,
  Ellipsis,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListCollapse,
  ListOrdered,
  ListTodo,
  Minus,
  Pilcrow,
  Quote,
  Redo2,
  Strikethrough,
  Table2,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { canRunRichCommand, richCommands } from './upstream/slashCommands';

const groups = [
  { label: '段落与标题', ids: ['paragraph', 'h1', 'h2', 'h3'] },
  { label: '文字格式', ids: ['bold', 'italic', 'strike'] },
  { label: '列表', ids: ['bullet', 'ordered', 'task'] },
  { label: '引用与插入', ids: ['quote', 'link', 'image'] },
  { label: '编辑历史', ids: ['undo', 'redo'] },
];
// Priority decides which commands stay visible, not their visual grouping or order.
const inlinePriority = [
  'bold',
  'italic',
  'h1',
  'bullet',
  'ordered',
  'paragraph',
  'undo',
  'link',
  'h2',
  'task',
  'redo',
  'quote',
  'h3',
  'strike',
  'image',
];
const overflow = [
  { label: '标题', ids: ['h4', 'h5', 'h6'] },
  { label: '插入内容', ids: ['details', 'table', 'code', 'inlineCode', 'mermaid', 'divider'] },
];
const icons: Record<string, LucideIcon> = {
  paragraph: Pilcrow,
  h1: Heading1,
  h2: Heading2,
  h3: Heading3,
  h4: Heading4,
  h5: Heading5,
  h6: Heading6,
  bold: Bold,
  italic: Italic,
  strike: Strikethrough,
  bullet: List,
  ordered: ListOrdered,
  task: ListTodo,
  quote: Quote,
  link: Link2,
  image: ImagePlus,
  table: Table2,
  code: Code2,
  inlineCode: Code2,
  mermaid: Code2,
  details: ListCollapse,
  divider: Minus,
  undo: Undo2,
  redo: Redo2,
};
const commandLabel = (id: string) =>
  id === 'undo' ? '撤销' : id === 'redo' ? '重做' : richCommands.get(id)!.label;
const preserveSelection = (event: React.MouseEvent) => {
  if (event.button === 0) event.preventDefault();
};

export function OrcaToolbar({
  editor,
  onCommand,
}: {
  editor: Editor | null;
  onCommand: (id: string) => boolean;
}) {
  const didSelect = useRef(false);
  const lane = useRef<HTMLDivElement>(null);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const [visibleCount, setVisibleCount] = useState(inlinePriority.length);
  useLayoutEffect(() => {
    const container = lane.current;
    const trigger = moreTrigger.current;
    if (!container || !trigger) return;
    const update = () => {
      const buttonWidth = trigger.getBoundingClientRect().width;
      if (buttonWidth === 0) return;
      const width = container.getBoundingClientRect().width;
      const gap = Number.parseFloat(getComputedStyle(container).columnGap) || 0;
      // Reserve one button for More. Between and within tool groups, the
      // horizontal spacing is the same, so moving a command costs one slot.
      const slots = Math.max(0, Math.floor((width - buttonWidth + 0.01) / (buttonWidth + gap)));
      setVisibleCount(Math.min(inlinePriority.length, slots));
    };
    update();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(container);
    observer.observe(trigger);
    return () => observer.disconnect();
  }, []);
  const status = useEditorState({
    editor,
    selector: ({ editor }) => ({
      available: editor
        ? [...richCommands.keys()].filter((id) => canRunRichCommand(editor, id))
        : [],
      active: editor
        ? [...richCommands.values()].filter((item) => item.active?.(editor)).map(({ id }) => id)
        : [],
      undo: editor?.can().undo() ?? false,
      redo: editor?.can().redo() ?? false,
    }),
  });

  const visible = new Set(inlinePriority.slice(0, visibleCount));
  const inline = groups
    .map(({ label, ids }) => ({ label, ids: ids.filter((id) => visible.has(id)) }))
    .filter(({ ids }) => ids.length > 0);
  const menuGroups = [
    ...groups.map(({ label, ids }) => ({ label, ids: ids.filter((id) => !visible.has(id)) })),
    ...overflow,
  ].filter(({ ids }) => ids.length > 0);
  const canRun = (id: string) => {
    if (id === 'undo') return status?.undo ?? false;
    if (id === 'redo') return status?.redo ?? false;
    return status?.available.includes(id) ?? false;
  };
  const run = (id: string) => {
    if (id === 'undo') return editor?.chain().focus().undo().run() ?? false;
    if (id === 'redo') return editor?.chain().focus().redo().run() ?? false;
    return onCommand(id);
  };

  return (
    <div className="orca-format-tools" ref={lane}>
      {inline.map((group) => (
        <div className="orca-tool-group" key={group.label} role="group" aria-label={group.label}>
          {group.ids.map((id) => {
            const command = richCommands.get(id);
            const label = commandLabel(id);
            const Icon = icons[id];
            return (
              <Button
                key={id}
                type="button"
                variant="ghost"
                size="icon-sm"
                title={label}
                aria-label={label}
                aria-pressed={command?.active ? (status?.active.includes(id) ?? false) : undefined}
                aria-haspopup={command?.dialog ? 'dialog' : undefined}
                disabled={!canRun(id)}
                onMouseDown={preserveSelection}
                onClick={() => run(id)}
              >
                <Icon aria-hidden="true" />
              </Button>
            );
          })}
        </div>
      ))}
      <div className="orca-tool-group">
        <DropdownMenu
          modal={false}
          onOpenChange={(open) => {
            if (open) didSelect.current = false;
          }}
        >
          <DropdownMenuTrigger asChild>
            <Button
              ref={moreTrigger}
              type="button"
              variant="outline"
              size="icon-sm"
              title="更多操作"
              aria-label="更多操作"
              disabled={!editor}
            >
              <Ellipsis aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto"
            onCloseAutoFocus={(event) => {
              if (didSelect.current) event.preventDefault();
            }}
          >
            {menuGroups.map((group, index) => (
              <div key={group.label} role="group" aria-label={group.label}>
                {index > 0 && <DropdownMenuSeparator />}
                <DropdownMenuLabel>{group.label}</DropdownMenuLabel>
                {group.ids.map((id) => {
                  const Icon = icons[id];
                  return (
                    <DropdownMenuItem
                      key={id}
                      disabled={!canRun(id)}
                      aria-haspopup={richCommands.get(id)?.dialog ? 'dialog' : undefined}
                      data-active={status?.active.includes(id) || undefined}
                      className="data-[active=true]:text-primary"
                      onSelect={() => {
                        didSelect.current = run(id);
                      }}
                    >
                      <Icon aria-hidden="true" className="mr-2 size-4" />
                      {commandLabel(id)}
                    </DropdownMenuItem>
                  );
                })}
              </div>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="font-normal text-muted-foreground">
              段落开头输入 <kbd>/</kbd> 插入内容
            </DropdownMenuLabel>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
