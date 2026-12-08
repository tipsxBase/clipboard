// Adapted from Orca, MIT, Copyright (c) 2026 Lovecast Inc. See LICENSE.
import type { MarkdownToken } from '@tiptap/core';

const detailsOpen = /^ {0,3}<details(?=[ \t>])([^<>\n]*)>[ \t]*$/i;
const detailsClose = /^ {0,3}<\/details>[ \t]*$/i;
const summaryLine = /^ {0,3}<summary>([^\n]*)<\/summary>[ \t]*$/i;
const fenceLine = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const maxNesting = 16;

type DetailsAttrs = { open: boolean; variant: string | null };

export type DetailsToken = MarkdownToken & {
  attrs: DetailsAttrs;
  summaryTokens: MarkdownToken[];
  bodyTokens: MarkdownToken[];
};

export type DetailsSource = {
  attrs: DetailsAttrs;
  raw: string;
  opening: string;
  closedOpening: string;
  summary: string;
  title: string;
  beforeBody: string;
  body: string;
  afterBody: string;
  closing: string;
};

function parseAttributes(attributes: string) {
  const attrs: DetailsAttrs = { open: false, variant: null };
  let openRange: { from: number; to: number } | undefined;
  const seen = new Set<string>();
  let rest = attributes;
  const pattern =
    /^[ \t]+(open|class|data-orca-toggle)(?:[ \t]*=[ \t]*(?:"([^"]*)"|'([^']*)'|([^\s"'=]+)))?(?=[ \t]|$)/i;
  while (rest.trim()) {
    const match = pattern.exec(rest);
    if (!match) return null;
    const [, key, double, single, unquoted] = match;
    const name = key.toLowerCase();
    const value = double ?? single ?? unquoted;
    if (seen.has(name)) return null;
    if (name === 'open') {
      if (value !== undefined && value !== '' && value.toLowerCase() !== 'open') return null;
      attrs.open = true;
      const from = attributes.length - rest.length;
      openRange = { from, to: from + match[0].length };
    } else if (name === 'class') {
      if (value !== 'orca-details') return null;
    } else {
      if (!value || !/^heading-[1-5]$/i.test(value)) return null;
      attrs.variant = value.toLowerCase();
    }
    seen.add(name);
    rest = rest.slice(match[0].length);
  }
  return { attrs, openRange };
}

export function withDetailsOpen(source: DetailsSource, open: boolean): string {
  if (source.attrs.open === open) return source.opening;
  if (!open) return source.closedOpening;
  const beforeClose = source.opening.slice(0, source.opening.indexOf('>'));
  const insert = beforeClose.trimEnd().length;
  return source.opening.slice(0, insert) + ' open' + source.opening.slice(insert);
}

export function renderDetailsAttrs(attrs: Record<string, unknown> | undefined): string {
  const variant =
    typeof attrs?.variant === 'string' && /^heading-[1-5]$/.test(attrs.variant)
      ? ` data-orca-toggle="${attrs.variant}"`
      : '';
  return `class="orca-details"${variant}${attrs?.open === true ? ' open' : ''}`;
}

/** Split a known envelope while ignoring tag-shaped text inside fenced code. */
export function readDetailsSource(source: string): DetailsSource | null {
  const firstLine = source.indexOf('\n');
  if (firstLine < 0) return null;
  const opening = source.slice(0, firstLine);
  const open = detailsOpen.exec(opening);
  const parsed = open && parseAttributes(open[1]);
  if (!parsed) return null;

  let summaryStart = firstLine + 1;
  while (summaryStart < source.length) {
    const end = source.indexOf('\n', summaryStart);
    if (end < 0) return null;
    if (source.slice(summaryStart, end).trim()) break;
    summaryStart = end + 1;
  }
  const summaryEnd = source.indexOf('\n', summaryStart);
  if (summaryEnd < 0) return null;
  const summary = source.slice(summaryStart, summaryEnd);
  const title = summaryLine.exec(summary)?.[1];
  if (title === undefined || /[<>]/.test(title)) return null;

  let depth = 1;
  let fence: string | undefined;
  for (let start = summaryEnd + 1; start < source.length; ) {
    const end = source.indexOf('\n', start);
    const lineEnd = end < 0 ? source.length : end;
    const line = source.slice(start, lineEnd);
    const marker = fenceLine.exec(line);
    if (fence) {
      if (
        marker &&
        marker[1][0] === fence[0] &&
        marker[1].length >= fence.length &&
        !marker[2].trim()
      ) {
        fence = undefined;
      }
    } else if (marker && !(marker[1][0] === '`' && marker[2].includes('`'))) {
      fence = marker[1];
    } else if (detailsOpen.test(line)) {
      if (++depth > maxNesting) return null;
    } else if (detailsClose.test(line) && --depth === 0) {
      const inner = source.slice(summaryEnd, start);
      // Strip only the structural newlines, never trim the enclosed Markdown.
      const beforeBody = /^(?:[ \t]*\n){1,2}/.exec(inner)?.[0] ?? '';
      const afterPrefix = inner.slice(beforeBody.length);
      const afterBody = /\n{1,2}$/.exec(afterPrefix)?.[0] ?? '';
      const prefix = source.slice(0, summaryStart);
      const attributesStart = opening.indexOf('<') + '<details'.length;
      const range = parsed.openRange;
      return {
        attrs: parsed.attrs,
        raw: source.slice(0, lineEnd),
        opening: prefix,
        closedOpening: range
          ? prefix.slice(0, attributesStart + range.from) + prefix.slice(attributesStart + range.to)
          : prefix,
        summary,
        title,
        beforeBody,
        body: afterPrefix.slice(0, afterPrefix.length - afterBody.length),
        afterBody,
        closing: line,
      };
    }
    start = lineEnd + 1;
  }
  return null;
}
