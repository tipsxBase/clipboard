// Adapted from Orca's rich-markdown-details-extension.ts (MIT, see upstream/LICENSE).
import {
  decodeHtmlEntities,
  encodeHtmlEntities,
  Node,
  type Editor,
  type MarkdownToken,
} from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Selection, TextSelection } from '@tiptap/pm/state';
import type { NodeViewConstructor } from '@tiptap/pm/view';
import {
  readDetailsSource,
  renderDetailsAttrs,
  type DetailsToken,
} from './upstream/detailsMarkdown';

type Chain = ReturnType<Editor['chain']>;

function decodeSummaryCode(tokens: MarkdownToken[]): MarkdownToken[] {
  return tokens.map((token) => {
    if (token.type === 'codespan') return { ...token, text: decodeHtmlEntities(token.text ?? '') };
    return token.tokens ? { ...token, tokens: decodeSummaryCode(token.tokens) } : token;
  });
}

const detailsView: NodeViewConstructor = (initialNode, view, getPos) => {
  const dom = document.createElement('div');
  dom.className = 'orca-details';
  const control = document.createElement('button');
  control.type = 'button';
  control.className = 'orca-details-toggle';
  control.contentEditable = 'false';
  const contentDOM = document.createElement('div');
  contentDOM.className = 'orca-details-content';
  dom.append(control, contentDOM);

  const update = (node: ProseMirrorNode, open = node.attrs.open === true) => {
    dom.dataset.open = String(open);
    if (node.attrs.variant) dom.dataset.variant = String(node.attrs.variant);
    else delete dom.dataset.variant;
    control.setAttribute('aria-expanded', String(open));
    control.setAttribute('aria-label', open ? '折叠小节' : '展开小节');
  };
  update(initialNode);

  control.addEventListener('click', () => {
    const position = getPos();
    if (position === undefined || view.composing) return;
    const { state } = view;
    const node = state.doc.nodeAt(position);
    if (node?.type !== initialNode.type) return;
    if (!view.editable) {
      update(node, dom.dataset.open !== 'true');
      return;
    }
    const wasOpen = node.attrs.open === true;
    const tr = state.tr.setNodeMarkup(position, undefined, { ...node.attrs, open: !wasOpen });
    const bodyStart = position + 1 + node.child(0).nodeSize;
    if (
      wasOpen &&
      state.selection.to > bodyStart &&
      state.selection.from < position + node.nodeSize - 1
    ) {
      // Never leave the selection inside a body we just hid.
      tr.setSelection(TextSelection.create(tr.doc, bodyStart - 1));
    }
    view.dispatch(tr);
  });

  return {
    dom,
    contentDOM,
    update(node) {
      if (node.type !== initialNode.type) return false;
      update(node);
      return true;
    },
    stopEvent: (event) => event.target instanceof globalThis.Node && control.contains(event.target),
    ignoreMutation: (mutation) =>
      mutation.type !== 'selection' && !contentDOM.contains(mutation.target),
  };
};

function unwrapEmptySummary(editor: Editor): boolean {
  const { state, view } = editor;
  const { $from, empty } = state.selection;
  if (
    !view.editable ||
    view.composing ||
    !empty ||
    $from.parent.type.name !== 'detailsSummary' ||
    $from.parent.content.size
  )
    return false;

  const depth = $from.depth - 1;
  const section = $from.node(depth);
  const start = $from.before(depth);
  // Lift the body intact, including hidden blocks or the initial empty paragraph.
  const tr = state.tr.replaceWith(start, $from.after(depth), section.child(1).content);
  tr.setSelection(Selection.near(tr.doc.resolve(start), 1));
  view.dispatch(tr.scrollIntoView());
  return true;
}

function enterDetailsBody(editor: Editor): boolean {
  const { state, view } = editor;
  const { $from, empty } = state.selection;
  if (view.composing || !empty || $from.parent.type.name !== 'detailsSummary') return false;
  const depth = $from.depth - 1;
  const node = $from.node(depth);
  if (node.type.name !== 'details') return false;
  const position = $from.before(depth);
  const bodyStart = position + 1 + node.child(0).nodeSize;
  const tr = state.tr;
  if (!node.attrs.open) tr.setNodeMarkup(position, undefined, { ...node.attrs, open: true });
  tr.setSelection(Selection.near(tr.doc.resolve(bodyStart + 1), 1));
  view.dispatch(tr.scrollIntoView());
  return true;
}

function exitEmptyDetailsBody(editor: Editor): boolean {
  const { state, view } = editor;
  const { $from, empty } = state.selection;
  if (
    view.composing ||
    !empty ||
    $from.parent.type.name !== 'paragraph' ||
    $from.parent.content.size ||
    $from.depth < 3
  )
    return false;
  const bodyDepth = $from.depth - 1;
  const body = $from.node(bodyDepth);
  if (body.type.name !== 'detailsContent' || $from.index(bodyDepth) !== body.childCount - 1) {
    return false;
  }
  const after = $from.after(bodyDepth - 1);
  const $after = state.doc.resolve(after);
  const paragraph = state.schema.nodes.paragraph;
  if (!$after.parent.canReplaceWith($after.index(), $after.index(), paragraph)) return false;
  const tr = state.tr;
  if (body.childCount > 1) tr.delete($from.before(), $from.after());
  const insert = tr.mapping.map(after);
  tr.insert(insert, paragraph.create());
  tr.setSelection(TextSelection.create(tr.doc, insert + 1));
  view.dispatch(tr.scrollIntoView());
  return true;
}

export function appendDetailsCommand(chain: Chain, variant: string | null = null): Chain {
  return chain.command(({ tr, dispatch }) => {
    const { $from, empty } = tr.selection;
    if (
      !empty ||
      !$from.parent.isTextblock ||
      $from.parent.type.spec.code ||
      $from.parent.type.name === 'detailsSummary'
    )
      return false;
    const { details, detailsSummary, detailsContent, paragraph } = tr.doc.type.schema.nodes;
    if (!details) return false;
    const replace = $from.parent.type === paragraph && !$from.parent.content.size;
    const position = replace ? $from.before() : $from.after();
    const $position = tr.doc.resolve(position);
    if (!['doc', 'detailsContent'].includes($position.parent.type.name)) return false;
    const index = $position.index();
    if (!$position.parent.canReplaceWith(index, index + (replace ? 1 : 0), details)) return false;
    if (dispatch) {
      const section = details.create({ open: true, variant }, [
        detailsSummary.create(),
        detailsContent.create(null, paragraph.create()),
      ]);
      tr.replaceWith(position, replace ? $from.after() : position, section);
      tr.setSelection(TextSelection.create(tr.doc, position + 2)).scrollIntoView();
    }
    return true;
  });
}

const Details = Node.create({
  name: 'details',
  group: 'block',
  content: 'detailsSummary detailsContent',
  defining: true,
  isolating: true,
  priority: 1000,
  addAttributes: () => ({
    open: {
      default: false,
      parseHTML: (element) => element.hasAttribute('open'),
      renderHTML: (attrs) => (attrs.open ? { open: '' } : {}),
    },
    variant: {
      default: null,
      parseHTML: (element) =>
        /^heading-[1-5]$/.test(element.getAttribute('data-orca-toggle') ?? '')
          ? element.getAttribute('data-orca-toggle')
          : null,
      renderHTML: ({ variant }) => (variant ? { 'data-orca-toggle': variant } : {}),
    },
  }),
  parseHTML: () => [{ tag: 'details.orca-details' }],
  renderHTML: ({ HTMLAttributes }) => ['details', { ...HTMLAttributes, class: 'orca-details' }, 0],
  addNodeView:
    () =>
    ({ node, view, getPos, decorations, innerDecorations }) =>
      detailsView(node, view, getPos, decorations, innerDecorations),
  addKeyboardShortcuts() {
    return {
      Backspace: () => unwrapEmptySummary(this.editor),
      Delete: () => unwrapEmptySummary(this.editor),
      Enter: () => enterDetailsBody(this.editor) || exitEmptyDetailsBody(this.editor),
      'Shift-Enter': () => enterDetailsBody(this.editor),
    };
  },
  markdownTokenizer: {
    name: 'details',
    level: 'block',
    start: (source) =>
      source.includes('<') ? source.search(/(?<=\n) {0,3}<details(?=[ \t>])/i) : -1,
    tokenize(src, _tokens, lexer) {
      const fold = readDetailsSource(src);
      if (!fold) return undefined;
      return {
        type: 'details',
        raw: fold.raw,
        attrs: fold.attrs,
        summaryTokens: decodeSummaryCode(lexer.inlineTokens(fold.title)),
        bodyTokens: lexer.blockTokens(fold.body),
      } as DetailsToken;
    },
  },
  parseMarkdown(token, helpers) {
    const parsed = token as DetailsToken;
    const title = helpers.createNode(
      'detailsSummary',
      {},
      helpers.parseInline(parsed.summaryTokens)
    );
    const body = helpers.parseBlockChildren(parsed.bodyTokens);
    const content = helpers.createNode(
      'detailsContent',
      {},
      body.length ? body : [helpers.createNode('paragraph')]
    );
    return helpers.createNode('details', parsed.attrs, [title, content]);
  },
  renderMarkdown(node, helpers) {
    const [summary, content] = node.content ?? [];
    const titleNodes = (summary?.content ?? []).map((child) => {
      if (child.type !== 'text' || !child.marks?.some((mark) => mark.type === 'code')) return child;
      // Unlike ordinary inline text, the Markdown serializer does not escape code.
      return { ...child, text: encodeHtmlEntities(child.text ?? '') };
    });
    const title = helpers
      .renderChildren(titleNodes, '')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const blocks = content?.content ?? [];
    const empty =
      blocks.length === 1 && blocks[0].type === 'paragraph' && !blocks[0].content?.length;
    const body = empty ? '' : helpers.renderChildren(blocks, '\n\n');
    return `<details ${renderDetailsAttrs(node.attrs)}>\n<summary>${title}</summary>\n\n${body}\n\n</details>`;
  },
});

const DetailsSummary = Node.create({
  name: 'detailsSummary',
  content: 'inline*',
  defining: true,
  parseHTML: () => [{ tag: 'summary' }],
  renderHTML: () => ['summary', { class: 'orca-details-summary' }, 0],
});

const DetailsContent = Node.create({
  name: 'detailsContent',
  content: 'block+',
  parseHTML: () => [{ tag: 'div[data-orca-details-body]' }],
  renderHTML: () => ['div', { 'data-orca-details-body': '', class: 'orca-details-body' }, 0],
});

export const detailsExtensions = [Details, DetailsSummary, DetailsContent];
