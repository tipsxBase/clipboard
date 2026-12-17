import type { NodeViewConstructor } from '@tiptap/pm/view';
import { renderMermaidSource } from '../markdownMedia';

// The diagram is a view of an ordinary editable code block, not stored HTML.
export const codeBlockNodeView: NodeViewConstructor = (initial) => {
  const dom = document.createElement('div');
  const pre = document.createElement('pre');
  const contentDOM = document.createElement('code');
  pre.append(contentDOM);
  dom.append(pre);
  const isMermaid = initial.attrs.language === 'mermaid';
  if (!isMermaid) return { dom, contentDOM };

  dom.className = 'clipo-mermaid';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'clipo-mermaid-toggle';
  toggle.contentEditable = 'false';
  const preview = document.createElement('div');
  preview.className = 'clipo-diagram';
  preview.contentEditable = 'false';
  preview.setAttribute('aria-live', 'polite');
  dom.prepend(preview, toggle);
  let node = initial;
  let editing = !node.textContent;
  let generation = 0;

  const redraw = () => {
    const current = ++generation;
    pre.hidden = !editing;
    preview.hidden = editing;
    toggle.textContent = editing ? '预览图表' : '编辑图表源码';
    if (editing) return;
    if (!node.textContent.trim()) {
      preview.textContent = 'Mermaid 图表为空。';
      return;
    }
    preview.textContent = '正在渲染 Mermaid…';
    const dark = document.documentElement.classList.contains('dark');
    void renderMermaidSource(node.textContent, dark)
      .then((svg) => {
        if (current === generation) preview.innerHTML = svg;
      })
      .catch(() => {
        if (current === generation) preview.textContent = '图表不可渲染，请检查 Mermaid 源码。';
      });
  };
  toggle.addEventListener('click', () => {
    editing = !editing;
    redraw();
  });
  const theme = new MutationObserver(redraw);
  theme.observe(document.documentElement, { attributeFilter: ['class'] });
  redraw();

  return {
    dom,
    contentDOM,
    update(next) {
      if (next.type !== node.type || next.attrs.language !== 'mermaid') return false;
      const changed = next.textContent !== node.textContent;
      node = next;
      if (changed && !editing) redraw();
      return true;
    },
    stopEvent: (event) =>
      event.target instanceof globalThis.Node &&
      (toggle.contains(event.target) || preview.contains(event.target)),
    ignoreMutation: (event) => event.type !== 'selection' && !contentDOM.contains(event.target),
    destroy() {
      generation += 1;
      theme.disconnect();
    },
  };
};
