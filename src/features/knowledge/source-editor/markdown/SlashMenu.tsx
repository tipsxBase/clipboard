import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { Editor } from '@tiptap/core';
import { Search } from 'lucide-react';
import { icons } from './commandIcons';
import { slashMatches, type SlashQuery } from './upstream/slashCommands';

export type SlashMenuState = SlashQuery & { filter: string; selected: number };

export function slashPlacement(
  viewport: Pick<DOMRect, 'left' | 'top' | 'bottom' | 'width'>,
  slash: Pick<DOMRect, 'left' | 'top' | 'bottom'>
) {
  const width = Math.max(0, Math.min(296, viewport.width - 16));
  const above = slash.top - viewport.top - 14;
  const below = viewport.bottom - slash.bottom - 14;
  const flip = below < 420 && above > below;
  return {
    width,
    left: Math.max(8, Math.min(slash.left - viewport.left, viewport.width - width - 8)),
    top: flip ? slash.top - viewport.top - 6 : slash.bottom - viewport.top + 6,
    transform: flip ? 'translateY(-100%)' : 'none',
    maxHeight: Math.max(0, Math.min(420, flip ? above : below)),
  };
}

interface Props {
  editor: Editor;
  viewport: RefObject<HTMLDivElement | null>;
  menu: SlashMenuState;
  onFilter: (filter: string) => void;
  onKey: (key: string) => boolean;
  onChoose: (id: string) => void;
  onClose: () => void;
}

export function SlashMenu({
  editor,
  viewport,
  menu,
  onFilter,
  onKey,
  onChoose,
  onClose,
}: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const matches = slashMatches({ query: menu.filter });

  useLayoutEffect(() => {
    const scroll = viewport.current;
    const element = panel.current;
    if (!scroll || !element) return;
    const place = () => {
      if (editor.isDestroyed || menu.from > editor.state.doc.content.size) return;
      const bounds = scroll.getBoundingClientRect();
      const slash = editor.view.coordsAtPos(menu.from);
      if (slash.bottom < bounds.top || slash.top > bounds.bottom) {
        onClose();
        return;
      }
      const layout = slashPlacement(bounds, slash);
      Object.assign(element.style, {
        width: layout.width + 'px',
        left: layout.left + 'px',
        top: layout.top + 'px',
        transform: layout.transform,
        maxHeight: layout.maxHeight + 'px',
      });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(scroll);
    observer.observe(editor.view.dom);
    scroll.addEventListener('scroll', place);
    return () => {
      observer.disconnect();
      scroll.removeEventListener('scroll', place);
    };
  }, [editor, viewport, menu.from, menu.to, onClose]);

  useLayoutEffect(() => {
    const items = list.current;
    const active = items?.querySelector<HTMLElement>('[data-clipo-menu-active]');
    if (!items || !active) return;
    if (!menu.selected) items.scrollTop = 0;
    else if (active.offsetTop < items.scrollTop) items.scrollTop = active.offsetTop;
    else if (active.offsetTop + active.offsetHeight > items.scrollTop + items.clientHeight)
      items.scrollTop = active.offsetTop + active.offsetHeight - items.clientHeight;
  }, [menu.selected, menu.filter]);

  return (
    <div
      className="clipo-slash-menu"
      ref={panel}
      role="group"
      aria-label="插入内容"
      onMouseDown={(event) => {
        if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
      }}
    >
      <label>
        <Search size={16} />
        <input
          aria-label="搜索块"
          placeholder="搜索块..."
          value={menu.filter}
          onChange={(event) => onFilter(event.target.value)}
          onBlur={onClose}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (onKey(event.key)) {
              event.preventDefault();
              event.stopPropagation();
              if (event.key === 'Escape') editor.commands.focus();
            }
          }}
        />
      </label>
      <div ref={list} className="clipo-slash-list">
        {!matches.length && <div role="status">没有匹配的命令</div>}
        {matches.map(({ id, group, label }, index) => {
          const Icon = icons[id];
          return (
            <div key={id}>
              {matches[index - 1]?.group !== group && (
                <div className="clipo-slash-group">{group}</div>
              )}
              <button
                type="button"
                tabIndex={-1}
                data-clipo-menu-active={index === menu.selected || undefined}
                onClick={() => onChoose(id)}
              >
                <span>
                  <Icon size={16} />
                </span>
                {label}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
