import DOMPurify from 'dompurify';
import { Marked, type MarkedExtension, type Tokens } from 'marked';

export type GeneratedMarkdown =
  | { kind: 'code'; source: string; language: string; complete: boolean }
  | { kind: 'math'; source: string; display: boolean; fallback: string }
  | { kind: 'checkbox'; checked: boolean };

/*
 * Math delimiter rules adapted from OpenCode v2.4.4, packages/ui/src/context/marked-parser.tsx.
 * Copyright (c) 2025 opencode. Licensed under MIT, see licenses/OpenCode-MIT.txt.
 */
const inlineDollarMath =
  /^\$\$(?!\$)((?:\\.|[^\\\n])*?(?:\\.|[^\\\n$]))\$\$|^\$(?=[^\s$])((?:\\.|[^\\\n$])*?(?:\\\S|[^\s\\$]))\$(?!\w)/;
const inlineParenMath = /^\\\(((?:\\.|[^\\\n])*?)\\\)/;
const blockMath = /^(\${1,2})\n((?:\\[^]|[^\\])+?)\n\1(?:\n|$)/;

function mathExtensions(
  render: (part: GeneratedMarkdown) => string
): MarkedExtension['extensions'] {
  const rules = [
    { name: 'displayMath', level: 'block', delimiter: '$', pattern: blockMath },
    { name: 'inlineDollarMath', level: 'inline', delimiter: '$', pattern: inlineDollarMath },
    { name: 'inlineParenMath', level: 'inline', delimiter: '\\(', pattern: inlineParenMath },
  ] as const;
  return rules.map(({ name, level, delimiter, pattern }) => ({
    name,
    level,
    start(source) {
      if (level === 'block') return;
      const position = source.indexOf(delimiter);
      return position === -1 ? undefined : position;
    },
    tokenizer(source) {
      const match = pattern.exec(source);
      if (!match) return;
      const fenced = level === 'block';
      const display = fenced ? match[1] === '$$' : name === 'inlineDollarMath' && !!match[1];
      return {
        type: name,
        raw: match[0],
        text: (fenced ? match[2] : (match[1] ?? match[2])).trim(),
        display,
      };
    },
    renderer(token) {
      return render({
        kind: 'math',
        source: token.text,
        display: token.display,
        fallback: token.raw.trimEnd(),
      });
    },
  }));
}

function createFootnotes() {
  const definitions = new Map<string, string>();
  const notes = new Map<string, { number: number; references: number }>();
  const label = (value: string) => value.toLowerCase();
  const extensions: MarkedExtension['extensions'] = [
    {
      name: 'footnoteDefinition',
      level: 'block',
      tokenizer(source) {
        const match =
          /^ {0,3}\[\^([^\]\s]+)\]:[ \t]*([^\n]*)(\n(?:(?: *\n)*[ \t]{4}[^\n]*(?:\n|$))*)?/.exec(
            source
          );
        if (!match) return;
        const id = label(match[1]);
        const continuation = (match[3] ?? '').replace(/^[ \t]{4}/gm, '');
        if (!definitions.has(id)) definitions.set(id, match[2] + continuation);
        return { type: 'footnoteDefinition', raw: match[0] };
      },
      renderer: () => '',
    },
    {
      name: 'footnoteReference',
      level: 'inline',
      start: (source) => source.indexOf('[^'),
      tokenizer(source) {
        const match = /^\[\^([^\]\s<>]+)\]/.exec(source);
        if (!match || !definitions.has(label(match[1]))) return;
        return { type: 'footnoteReference', raw: match[0], id: label(match[1]) };
      },
      renderer({ id }) {
        const note = notes.get(id) ?? { number: notes.size + 1, references: 0 };
        notes.set(id, note);
        note.references += 1;
        return `<sup><a id="footnote-ref-${note.number}-${note.references}" href="#footnote-${note.number}">${note.number}</a></sup>`;
      },
    },
  ];

  return {
    extensions,
    render(parser: Marked) {
      if (!notes.size) return '';
      const items = [...notes].map(([id, { number, references }]) => {
        const content = parser.parse(definitions.get(id), { async: false });
        const links = Array.from(
          { length: references },
          (_, index) => `<a href="#footnote-ref-${number}-${index + 1}">↩</a>`
        ).join(' ');
        return `<li id="footnote-${number}">${content}${links}</li>`;
      });
      return `<section><ol>${items.join('')}</ol></section>`;
    },
  };
}

function closedFence(raw: string) {
  const opening = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1];
  if (!opening) return true;
  const lines = raw.trimEnd().split('\n');
  const closing = /^ {0,3}([`~]+)$/.exec(lines[lines.length - 1])?.[1];
  return (
    lines.length > 1 &&
    Boolean(closing?.startsWith(opening)) &&
    closing === opening[0].repeat(closing.length)
  );
}

const allowedTags = [
  'a',
  'abbr',
  'audio',
  'b',
  'blockquote',
  'br',
  'caption',
  'cite',
  'code',
  'dd',
  'del',
  'details',
  'dfn',
  'div',
  'dl',
  'dt',
  'em',
  'figcaption',
  'figure',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'img',
  'kbd',
  'li',
  'mark',
  'ol',
  'p',
  'pre',
  'q',
  's',
  'samp',
  'section',
  'small',
  'source',
  'span',
  'strong',
  'sub',
  'summary',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'u',
  'ul',
  'var',
  'video',
  'wbr',
];

const allowedAttrs = [
  'align',
  'alt',
  'colspan',
  'href',
  'id',
  'open',
  'rowspan',
  'src',
  'start',
  'title',
  'type',
];

export function parseChatMarkdown(source: string, streaming: boolean) {
  const parts: GeneratedMarkdown[] = [];
  // Only this parser can produce decorations accepted by the projection. Authored data attributes
  // are discarded, including attempts to imitate media or action controls.
  const decorationAttribute = `data-md-${crypto.randomUUID()}`;
  const decorate = (part: GeneratedMarkdown, block = false) => {
    const slot = parts.push(part) - 1;
    const element = block ? 'div' : 'span';
    return `<${element} ${decorationAttribute}="${slot}"></${element}>${block ? '\n' : ''}`;
  };
  const footnotes = createFootnotes();
  const parser = new Marked({
    gfm: true,
    extensions: [...footnotes.extensions, ...mathExtensions(decorate)],
    renderer: {
      code(token: Tokens.Code) {
        const language = token.lang?.match(/^\S+/)?.[0].toLowerCase() ?? '';
        return decorate(
          {
            kind: 'code',
            source: token.text,
            language,
            complete: !streaming || closedFence(token.raw),
          },
          true
        );
      },
      checkbox(token: Tokens.Checkbox) {
        return decorate({ kind: 'checkbox', checked: token.checked });
      },
    },
  });
  const html = parser.parse(source, { async: false });
  const dom = DOMPurify.sanitize(html + footnotes.render(parser), {
    ALLOWED_TAGS: allowedTags,
    ALLOWED_ATTR: [...allowedAttrs, decorationAttribute],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  });
  return { dom, parts, decorationAttribute };
}
