import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ChevronRight, ListTree, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

type Heading = { level: number; title: string; target: HTMLElement };
type Entry = Heading & { id: string; children: Entry[]; parent?: Entry };

function tree(headings: Heading[]) {
  const roots: Entry[] = [];
  const stack: Entry[] = [];
  const count = new Map<string, number>();
  const entries = headings.map((heading) => {
    while (stack.length && stack[stack.length - 1].level >= heading.level) stack.pop();
    const key = heading.level + ':' + heading.title;
    const occurrence = (count.get(key) ?? 0) + 1;
    count.set(key, occurrence);
    const entry: Entry = {
      ...heading,
      id: key + ':' + occurrence,
      children: [],
      parent: stack[stack.length - 1],
    };
    (stack[stack.length - 1]?.children ?? roots).push(entry);
    stack.push(entry);
    return entry;
  });
  return { roots, entries };
}

type Props = {
  host: RefObject<HTMLDivElement | null>;
  visible: boolean;
  close: () => void;
};

export function MarkdownOutline({ host, visible, close }: Props) {
  const { t } = useTranslation();
  const [depth, setDepth] = useState(6);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const { roots, entries } = useMemo(() => tree(headings), [headings]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    if (!visible) {
      setHeadings([]);
      return;
    }
    const root = host.current?.querySelector('.clipo-rich-document');
    if (!root) return;
    const read = () => {
      const rows: Heading[] = [];
      for (const el of root.querySelectorAll<HTMLElement>(
        '.clipo-editor :is(h1,h2,h3,h4,h5,h6), .clipo-details[data-variant^="heading-"] > .clipo-details-content > summary'
      )) {
        if (
          el.closest(
            '.clipo-details[data-open="false"] > .clipo-details-content > .clipo-details-body'
          )
        )
          continue;
        const level =
          el.tagName === 'SUMMARY'
            ? Number(el.closest<HTMLElement>('.clipo-details')?.dataset.variant?.slice(-1))
            : Number(el.tagName[1]);
        rows.push({ title: el.textContent?.trim() ?? '', level, target: el });
      }
      setHeadings(rows);
    };
    read();
    const observer = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(read, 80);
    });
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['data-open', 'data-variant'],
    });
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [host, visible]);

  useEffect(() => {
    if (!visible) return;
    const viewport = host.current?.querySelector('.knowledge-markdown-scroll');
    const update = () => {
      const top = (viewport?.getBoundingClientRect().top ?? 0) + 20;
      let low = 0,
        high = entries.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        const { target } = entries[mid];
        if (target.getBoundingClientRect().top <= top) low = mid + 1;
        else high = mid;
      }
      setActive(Math.max(0, low - 1));
    };
    update();
    viewport?.addEventListener('scroll', update);
    return () => viewport?.removeEventListener('scroll', update);
  }, [entries, host, visible]);

  let current: Entry | undefined = entries[active];
  for (let parent = current?.parent; parent; parent = parent.parent) {
    if ((current && current.level > depth) || collapsed.has(parent.id)) current = parent;
  }

  useEffect(() => {
    const row = list.current?.querySelector<HTMLElement>('[aria-current]');
    if (!row || !list.current) return;
    const r = row.getBoundingClientRect(),
      bounds = list.current.getBoundingClientRect();
    if (r.top < bounds.top) list.current.scrollTop += r.top - bounds.top;
    else if (r.bottom > bounds.bottom) list.current.scrollTop += r.bottom - bounds.bottom;
  }, [current]);

  function jump(entry: Entry) {
    const viewport = entry.target.closest('.knowledge-markdown-scroll');
    if (viewport)
      viewport.scrollTop +=
        entry.target.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 12;
    setActive(entries.indexOf(entry));
  }

  function rows(group: Entry[], indent = 0): React.ReactNode {
    return group.map((entry) => {
      if (entry.level > depth) return null;
      const branch = entry.children.some((child) => child.level <= depth);
      const folded = collapsed.has(entry.id);
      const label = entry.title || t('knowledge.outlineUntitled');
      return (
        <div key={entry.id}>
          <div
            className={
              current === entry
                ? 'flex items-center rounded-md bg-accent text-accent-foreground'
                : 'flex items-center rounded-md hover:bg-muted'
            }
            style={{ paddingInlineStart: indent * 14 }}
          >
            {branch ? (
              <button
                type="button"
                className="flex size-6 shrink-0 items-center justify-center rounded hover:bg-foreground/10"
                aria-label={label}
                aria-expanded={!folded}
                onClick={() =>
                  setCollapsed((old) => {
                    const next = new Set(old);
                    if (folded) next.delete(entry.id);
                    else next.add(entry.id);
                    return next;
                  })
                }
              >
                <ChevronRight className={folded ? 'size-4' : 'size-4 rotate-90'} />
              </button>
            ) : (
              <span className="w-6 shrink-0" />
            )}
            <button
              type="button"
              title={label}
              aria-current={current === entry ? 'location' : undefined}
              className="min-w-0 flex-1 truncate py-1.5 pr-1 text-left"
              onClick={() => jump(entry)}
            >
              {label}
            </button>
          </div>
          {branch && !folded && rows(entry.children, indent + 1)}
        </div>
      );
    });
  }
  if (!visible) return null;
  return (
    <nav
      aria-label={t('knowledge.outline')}
      className="markdown-outline flex min-h-0 flex-col text-muted-foreground"
    >
      <div className="flex min-h-[42px] items-center gap-0.5 border-b px-2">
        <ListTree className="size-4 shrink-0" />
        <strong className="mr-auto px-1 text-xs">{t('knowledge.outline')}</strong>
        {[1, 2, 3, 4, 5, 6].map((level) => (
          <button
            type="button"
            key={level}
            title={t('knowledge.outlineDepth', { level })}
            aria-pressed={depth === level}
            className="h-6 rounded px-1 text-[11px] font-semibold hover:bg-muted aria-pressed:bg-accent aria-pressed:text-foreground"
            onClick={() => setDepth(level)}
          >
            H{level}
          </button>
        ))}
        <button
          type="button"
          aria-label={t('knowledge.closeOutline')}
          onClick={close}
          className="rounded p-1 hover:bg-muted"
        >
          <X className="size-4" />
        </button>
      </div>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto p-1 text-[13px]">
        {roots.some((entry) => entry.level <= depth) ? (
          rows(roots)
        ) : (
          <p className="p-3 text-center">
            {t(roots.length ? 'knowledge.outlineFiltered' : 'knowledge.outlineEmpty')}
          </p>
        )}
      </div>
    </nav>
  );
}
