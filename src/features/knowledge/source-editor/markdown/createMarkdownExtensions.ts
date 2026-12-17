import {
  getExtensionField,
  getSchema,
  Extension,
  Mark,
  Node,
  type Extensions,
  type JSONContent,
} from '@tiptap/core';
import Image from '@tiptap/extension-image';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { Markdown, MarkdownManager } from '@tiptap/markdown';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin } from '@tiptap/pm/state';
import type { NodeViewConstructor } from '@tiptap/pm/view';
import StarterKit from '@tiptap/starter-kit';
import { Marked, type marked, type Token, type TokensList } from 'marked';
import { namedAnchor } from '../documentAnchors';
import { resolveImageSource } from '../markdownMedia';
import { blockBytesPreserved, readBlockSource, reconcileBlockSource } from './upstream/blockSource';
import { toLf } from './upstream/sourceReconcile';
import type { RichDraftCodec } from './markdownCommit';
import { detailsExtensions } from './detailsExtension';
import { createDetailsSourceProof } from './detailsSourceProof';
import { MarkdownBlockTokenizer } from './markdownBlockTokenizer';
import type { DetailsToken } from './upstream/detailsMarkdown';

function createMarked(validateTokens?: (tokens: TokensList) => void): typeof marked {
  const instance = new Marked({ gfm: true });
  const Lexer = instance.Lexer;
  // Tiptap constructs its lexer without passing options.
  const ScopedLexer = class extends Lexer {
    private readonly guardedTokenizer?: MarkdownBlockTokenizer;

    constructor(options = instance.defaults) {
      const tokenizer = options.tokenizer ?? new MarkdownBlockTokenizer();
      super({ ...options, tokenizer });
      if (tokenizer instanceof MarkdownBlockTokenizer) this.guardedTokenizer = tokenizer;
    }

    blockTokens(source: string, tokens?: Token[], lastParagraphClipped?: boolean): Token[];
    blockTokens(source: string, tokens?: TokensList, lastParagraphClipped?: boolean): TokensList;
    blockTokens(source: string, tokens?: Token[], lastParagraphClipped?: boolean): Token[] {
      const tokenize = () => super.blockTokens(source, tokens, lastParagraphClipped);
      return this.guardedTokenizer
        ? this.guardedTokenizer.withBlockSource(source, tokenize)
        : tokenize();
    }

    lex(source: string): TokensList {
      const tokens = super.lex(source);
      // Admit only standalone markers. Never render the original HTML.
      for (const [index, token] of tokens.entries()) {
        if (token.type === 'html' && /^<br\s*\/?>$/i.test(token.raw.trim())) {
          tokens[index] = { type: 'paragraph', raw: token.raw, text: '', tokens: [] };
        } else if (token.type === 'paragraph' || token.type === 'html') {
          const target = namedAnchor(token.raw);
          if (target) tokens[index] = { type: 'markdownAnchor', raw: token.raw, text: target };
        }
      }
      // Validate the exact tokens Tiptap will consume, without a separate lexer pass.
      validateTokens?.(tokens);
      return tokens;
    }
  };
  instance.Lexer = ScopedLexer as typeof Lexer;
  return instance as unknown as typeof marked;
}

const MarkdownAnchor = Node.create({
  name: 'markdownAnchor',
  group: 'block',
  atom: true,
  selectable: false,
  addAttributes: () => ({ target: { default: '' } }),
  renderHTML: ({ node }) => [
    'div',
    { 'data-markdown-anchor': node.attrs.target, 'aria-hidden': 'true' },
  ],
  parseMarkdown: (token, helpers) => helpers.createNode('markdownAnchor', { target: token.text }),
  renderMarkdown: (node) => `<a id="${node.attrs?.target}"></a>`,
});

const WikiLink = Node.create({
  name: 'wikiLink',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes: () => ({ target: { default: '' } }),
  renderHTML: ({ node }) => [
    'span',
    { class: 'clipo-wikilink', 'data-wiki-target': String(node.attrs.target) },
    String(node.attrs.target),
  ],
  markdownTokenizer: {
    name: 'wikiLink',
    level: 'inline',
    start: '[[',
    tokenize(source) {
      const match = /^\[\[([^\][\n]+)\]\]/.exec(source);
      if (match) return { type: 'wikiLink', raw: match[0], text: match[1] };
      return undefined;
    },
  },
  parseMarkdown: (token, helpers) => helpers.createNode('wikiLink', { target: token.text }),
  renderMarkdown: (node) => `[[${node.attrs?.target ?? ''}]]`,
});

function escapeCellPipe(markdown: string): string {
  return markdown.replace(/(\\*)\|/g, (_match, slashes: string) =>
    slashes.length % 2 ? slashes + '|' : slashes + '\\|'
  );
}

const MarkdownTable = Table.extend({
  // Navigation is handled at the view boundary, where the real IME event is available.
  addKeyboardShortcuts() {
    const inherited = this.parent?.() ?? {};
    delete inherited.Tab;
    delete inherited['Shift-Tab'];
    return inherited;
  },
  renderMarkdown(node, helpers) {
    const rows = node.content ?? [];
    const header = rows[0]?.content ?? [];
    const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
    const divider = (cell: JSONContent) => {
      switch (cell.attrs?.align) {
        case 'left':
          return ':---';
        case 'center':
          return ':---:';
        case 'right':
          return '---:';
        default:
          return '---';
      }
    };
    const rendered = rows.map((row) =>
      line(
        (row.content ?? []).map((cell) =>
          escapeCellPipe(
            helpers
              .renderChildren(cell.content ?? [])
              .replace(/\n/g, ' ')
              .trim()
          )
        )
      )
    );
    return [rendered[0], line(header.map(divider)), ...rendered.slice(1)].join('\n');
  },
}).configure({ renderWrapper: true });

const TableAlignment = Extension.create({
  name: 'markdownTableAlignment',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction(transactions, _previous, state) {
          if (!transactions.some((transaction) => transaction.docChanged)) return null;
          const tr = state.tr;
          state.doc.descendants((table, tablePos) => {
            if (table.type.spec.tableRole !== 'table' || !table.firstChild) return;
            const header = table.firstChild;
            table.forEach((row, rowOffset, rowIndex) => {
              if (rowIndex === 0) return;
              row.forEach((cell, cellOffset, column) => {
                const align = header.maybeChild(column)?.attrs.align;
                if (
                  !align ||
                  cell.attrs.align ||
                  cell.attrs.colspan !== 1 ||
                  cell.attrs.rowspan !== 1
                )
                  return;
                tr.setNodeMarkup(tablePos + rowOffset + cellOffset + 2, undefined, {
                  ...cell.attrs,
                  align,
                });
              });
            });
          });
          return tr.docChanged ? tr : null;
        },
      }),
    ];
  },
});

const MarkdownStarter = StarterKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map((extension) => {
      if (extension.name === 'code' && extension instanceof Mark) {
        // Permit **text `code` text** while keeping other mark exclusions.
        return extension.extend({ excludes: 'code italic strike underline link' });
      }
      if (!(extension instanceof Node)) return extension;
      if (extension.name === 'orderedList') {
        return guardListTokenizer(extension, /^[^\S\n]*\d+\.[^\S\n]+/, boundOrderedListSource);
      }
      if (extension.name !== 'paragraph') return extension;
      const parseParagraph = getExtensionField(extension, 'parseMarkdown');
      return extension.extend({
        parseMarkdown(token, helpers) {
          const tokens = token.tokens ?? [];
          if (tokens.length === 1 && tokens[0].type === 'image') {
            return helpers.createNode('paragraph', undefined, helpers.parseInline(tokens));
          }
          return parseParagraph?.(token, helpers) ?? null;
        },
      });
    });
  },
});

function guardListTokenizer(
  extension: Node,
  prefix: RegExp,
  bound?: (source: string) => string | null
): Node {
  const tokenizer = getExtensionField(extension, 'markdownTokenizer');
  if (!tokenizer) return extension;
  return extension.extend({
    markdownTokenizer: {
      ...tokenizer,
      tokenize(source, tokens, lexer) {
        // Tiptap splits the entire remaining source, even when the first item cannot match.
        if (!prefix.test(source)) return;
        const input = bound ? bound(source) : source;
        if (input !== null) return tokenizer.tokenize(input, tokens, lexer);
      },
    },
  });
}

function isOrderedListItem(line: string): boolean {
  const marker = /^\s*\d+\./.exec(line);
  if (!marker) return false;
  const rest = line.slice(marker[0].length);
  const content = rest.trimStart();
  return content.length < rest.length && /^[^\n\r\u2028\u2029]*$/.test(content);
}

function boundOrderedListSource(source: string): string | null {
  const firstLineEnd = source.indexOf('\n');
  if (!isOrderedListItem(firstLineEnd === -1 ? source : source.slice(0, firstLineEnd))) {
    return null;
  }
  let sawBlankLine = false;
  for (let offset = firstLineEnd + 1; offset > 0 && offset < source.length; ) {
    const end = source.indexOf('\n', offset);
    const line = source.slice(offset, end === -1 ? undefined : end);
    if (isOrderedListItem(line)) sawBlankLine = false;
    else if (!line.trim()) sawBlankLine = true;
    // Match Tiptap 3.22's stop condition; later releases have more paragraph interrupters.
    else if (sawBlankLine && !/^\s/.test(line)) return source.slice(0, offset - 1);
    if (end === -1) break;
    offset = end + 1;
  }
  return source;
}

const MarkdownImage = Image.extend({
  renderHTML({ HTMLAttributes }) {
    const { src, ...attributes } = HTMLAttributes;
    return ['img', { ...attributes, src: src && resolveImageSource(String(src)), loading: 'lazy' }];
  },
  renderMarkdown(node) {
    const { src = '', alt = '', title } = node.attrs ?? {};
    const escapedAlt = String(alt ?? '').replace(/[[\]\\]/g, (char) => '\\' + char);
    return title ? `![${escapedAlt}](${src} "${title}")` : `![${escapedAlt}](${src})`;
  },
}).configure({ inline: true, allowBase64: true });

export function createMarkdownExtensions(
  includeMarkdown = true,
  codeBlockView?: NodeViewConstructor
): Extensions {
  const starter = codeBlockView
    ? MarkdownStarter.extend({
        addExtensions() {
          return (this.parent?.() ?? []).map((extension) => {
            if (extension.name !== 'codeBlock' || !(extension instanceof Node)) return extension;
            return extension.extend({
              addNodeView:
                () =>
                ({ node, view, getPos, decorations, innerDecorations }) =>
                  codeBlockView(node, view, getPos, decorations, innerDecorations),
            });
          });
        },
      })
    : MarkdownStarter;
  const extensions = [
    starter.configure({
      trailingNode: false,
      link: { openOnClick: false, autolink: false, linkOnPaste: false },
    }),
    MarkdownTable,
    TableAlignment,
    TableRow,
    TableHeader.extend({ content: 'paragraph' }),
    TableCell.extend({ content: 'paragraph' }),
    MarkdownImage,
    guardListTokenizer(TaskList, /^\s*[-+*][^\S\n]+\[[ xX]\][^\S\n]+/),
    TaskItem.configure({ nested: true }),
    WikiLink,
    MarkdownAnchor,
    ...detailsExtensions,
  ];
  return includeMarkdown
    ? [...extensions, Markdown.configure({ marked: createMarked() })]
    : extensions;
}

type Admission =
  | { status: 'rich'; canonical: string; document: JSONContent }
  | { status: 'source'; reason: string };

export interface MarkdownCodec extends RichDraftCodec {
  admit(source: string): Admission;
  parse(source: string): ProseMirrorNode;
}

export function createMarkdownCodec(): MarkdownCodec {
  const extensions = createMarkdownExtensions(false);
  const schema = getSchema(extensions);
  const instance = createMarked(validateDocumentTokens);
  const manager = new MarkdownManager({ extensions, marked: instance });
  const lex = (source: string) => instance.lexer(source);
  function validateDocumentTokens(tokens: TokensList) {
    if (Object.keys(tokens.links).length) throw new Error('引用式链接或脚注需要源码模式。');
    const validate = (children: Token[]) =>
      instance.walkTokens(children, (token) => {
        if (token.type === 'details') {
          const fold = token as unknown as DetailsToken;
          validate(fold.summaryTokens as Token[]);
          validate(fold.bodyTokens as Token[]);
        }
        if (token.type === 'html' || token.type === 'def') {
          throw new Error('原始 HTML、引用链接或脚注需要源码模式。');
        }
        if (token.type === 'list_item' && /^\s*[-+*]\s+\[[ xX]\][\t ]*(?:\n|$)/.test(token.raw)) {
          throw new Error('空任务项可能与下一项合并，请在源码模式编辑。');
        }
      });
    validate(tokens);
  }

  function parse(source: string) {
    if (source.includes('\0')) {
      throw new Error('正文含有空字符（NUL），请在源码模式检查并处理后再切换到富文本。');
    }
    if (source.includes('\r') && /[\r\n]/.test(source.replace(/\r\n/g, ''))) {
      throw new Error('该文档使用混合换行，请在源码模式编辑。');
    }
    const lf = toLf(source);
    if (/^\uFEFF?---[ \t]*\n[\s\S]*?\n(?:---|\.\.\.)[ \t]*(?:\n|$)/.test(lf)) {
      throw new Error('含文档元数据，请在源码模式编辑。');
    }
    const parsed = manager.parse(lf);
    const doc = parsed.content?.length
      ? schema.nodeFromJSON(parsed)
      : schema.topNodeType.createAndFill()!;
    doc.check();
    doc.descendants((node, _position, parent) => {
      if (
        node.type.name === 'details' &&
        parent &&
        parent.type.name !== 'doc' &&
        parent.type.name !== 'detailsContent'
      ) {
        throw new Error('引用、列表等结构里的折叠小节需要源码模式。');
      }
    });
    return doc;
  }
  const roundTrip = (source: string) => {
    try {
      return manager.serialize(parse(source).toJSON());
    } catch {
      return null;
    }
  };
  let cachedSource: string | undefined;
  let cachedBlocks: ReturnType<typeof readBlockSource>;
  const baseline = (source: string) => {
    if (cachedSource === source) return cachedBlocks;
    cachedBlocks = readBlockSource(source, parse, lex);
    cachedSource = source;
    return cachedBlocks;
  };
  const detailsProof = createDetailsSourceProof(parse, lex, roundTrip);
  let lastAdmission: { source: string; result: Admission } | undefined;
  return {
    parse,
    roundTrip,
    admit(source) {
      if (lastAdmission?.source === source) return lastAdmission.result;
      let result: Admission;
      try {
        const document = parse(source).toJSON();
        // Keep the canonical baseline for saving, but do not reparse it on open.
        result = { status: 'rich', canonical: manager.serialize(document), document };
      } catch (error) {
        result = {
          status: 'source',
          reason: error instanceof Error ? error.message : 'Markdown 不受支持。',
        };
      }
      // React may evaluate the initializer twice in development. Reuse the exact same snapshot.
      lastAdmission = { source, result };
      return result;
    },
    untouchedBlocksPreserved(original, candidate) {
      const before = baseline(original);
      const after = readBlockSource(candidate, parse, lex);
      return !!before && !!after && blockBytesPreserved(before, after, detailsProof.check);
    },
    reconcileBlocks(original, editedCanonical) {
      const before = baseline(original);
      const after = readBlockSource(editedCanonical, parse, lex);
      return before && after
        ? reconcileBlockSource(before, after, original, roundTrip, detailsProof.patch)
        : null;
    },
  };
}
