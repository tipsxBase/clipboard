// Adapted from Orca, MIT, Copyright (c) 2026 Lovecast Inc. See LICENSE.
import type { Node } from '@tiptap/pm/model';
import { diffArrays } from 'diff';
import { extractAbsorbedBlankLines } from '@tiptap/markdown';
import type { Token } from 'marked';
import { reconcileSourcePatch, restoreSourceEol, toLf } from './sourceReconcile';

type Block = { node: Node; source: string; separator: string };
type BlockDocument = { leading: string; blocks: Block[] };
type CheckChangedBlock = (before: Block, after: Block) => boolean;
type PatchChangedBlock = (before: Block, after: Block) => string | null;

export function readBlockSource(
  source: string,
  parse: (text: string) => Node,
  lex: (text: string) => Token[]
): BlockDocument | null {
  const lf = toLf(source);
  const doc = parse(lf);
  // Match MarkdownManager 3.31 when headings absorb trailing paragraph separators.
  const tokens = extractAbsorbedBlankLines(lex(lf));
  if (tokens.map((token) => token.raw).join('') !== lf) return null;
  const blocks: Block[] = [];
  let leading = '';
  const appendSpace = (space: string) => {
    const previous = blocks[blocks.length - 1];
    if (previous) previous.separator += space;
    else leading += space;
  };
  const lastContent = tokens.reduce(
    (last, token, index) => (token.type === 'space' ? last : index),
    -1
  );
  for (const [index, token] of tokens.entries()) {
    if (token.type === 'space') {
      // Follow the same empty-paragraph boundary rules as the Markdown manager.
      const separators: string[] = [];
      let offset = 0;
      for (const boundary of token.raw.matchAll(/\n\n/g)) {
        separators.push(token.raw.slice(offset, boundary.index + 2));
        offset = boundary.index + 2;
      }
      if (!separators.length || lastContent === -1) {
        appendSpace(token.raw);
        continue;
      }
      const hasPrevious = blocks.length > 0;
      if (hasPrevious) appendSpace(separators.shift()!);
      if (hasPrevious && index > lastContent) separators.push(token.raw.slice(offset));
      for (const separator of separators) {
        const empty = doc.maybeChild(blocks.length);
        if (!empty || empty.type.name !== 'paragraph' || empty.content.size) return null;
        blocks.push({ node: empty, source: '', separator });
      }
      if (!hasPrevious || index < lastContent) appendSpace(token.raw.slice(offset));
      continue;
    }
    const raw = token.raw.replace(/\n+$/, '');
    // Confirm the lexer-derived range represents exactly one matching top-level PM node.
    const isolated = parse(raw);
    if (isolated.childCount !== 1 || !doc.maybeChild(blocks.length)?.eq(isolated.child(0))) {
      return null;
    }
    blocks.push({ node: isolated.child(0), source: raw, separator: token.raw.slice(raw.length) });
  }
  if (blocks.length === 0 && !lf.trim()) return { leading: lf, blocks };
  return doc.childCount === blocks.length ? { leading, blocks } : null;
}

const sameNode = (before: Block, after: Block) => before.node.eq(after.node);

function matchBlocks(before: Block[], after: Block[]) {
  if (before.length === after.length) {
    const changed = before.flatMap((block, index) =>
      sameNode(block, after[index]) ? [] : [index]
    );
    // An LCS can match a repeated paragraph to its neighbor and model a
    // single in-place edit as an unrelated insertion and deletion.
    if (changed.length === 1) {
      const index = changed[0];
      return [
        { value: after.slice(0, index), count: index, added: false, removed: false },
        { value: [before[index]], count: 1, added: false, removed: true },
        { value: [after[index]], count: 1, added: true, removed: false },
        {
          value: after.slice(index + 1),
          count: after.length - index - 1,
          added: false,
          removed: false,
        },
      ];
    }
  }
  return diffArrays(before, after, { comparator: sameNode, maxEditLength: 256 });
}

function ambiguousRepeatedBlocks(before: Block[], after: Block[]): boolean {
  const styles = new Map<string, { source: string; count: number; multiple: boolean }>();
  for (const block of before) {
    const key = JSON.stringify(block.node.toJSON());
    const entry = styles.get(key);
    if (!entry) styles.set(key, { source: block.source, count: 1, multiple: false });
    else {
      entry.count += 1;
      entry.multiple ||= entry.source !== block.source;
    }
  }
  if (![...styles.values()].some((style) => style.multiple)) return false;
  for (const block of after) {
    const entry = styles.get(JSON.stringify(block.node.toJSON()));
    if (entry) entry.count -= 1;
  }
  return [...styles.values()].some((style) => style.multiple && style.count !== 0);
}

export function blockBytesPreserved(
  before: BlockDocument,
  after: BlockDocument,
  checkChangedBlock?: CheckChangedBlock
): boolean {
  if (before.leading !== after.leading || ambiguousRepeatedBlocks(before.blocks, after.blocks)) {
    return false;
  }
  const changes = matchBlocks(before.blocks, after.blocks);
  if (!changes) return false;
  let originalIndex = 0;
  let removed: Block[] = [];
  return changes.every((change) => {
    if (change.added) {
      const old = removed;
      removed = [];
      if (!checkChangedBlock) return true;
      if (old.length === change.count) {
        return change.value.every((block, index) => checkChangedBlock(old[index], block));
      }
      const oldSections = old.filter((block) => block.node.type.name === 'details');
      const newSections = change.value.filter((block) => block.node.type.name === 'details');
      return (
        !oldSections.length ||
        !newSections.length ||
        (oldSections.length === newSections.length &&
          newSections.every((block, index) => checkChangedBlock(oldSections[index], block)))
      );
    }
    const index = originalIndex;
    originalIndex += change.count;
    if (change.removed) {
      removed = change.value;
      return true;
    }
    removed = [];
    return change.value.every((block, offset) => {
      const previous = before.blocks[index + offset];
      // Retain exact bytes in unchanged blocks. A previously final block may need
      // a new boundary when another block is appended after it.
      return (
        previous.source === block.source &&
        (previous.separator === block.separator ||
          (index + offset === before.blocks.length - 1 &&
            block.separator.startsWith(previous.separator)))
      );
    });
  });
}

export function reconcileBlockSource(
  before: BlockDocument,
  after: BlockDocument,
  original: string,
  roundTrip: (source: string) => string | null,
  patchChangedBlock?: PatchChangedBlock
): string | null {
  if (ambiguousRepeatedBlocks(before.blocks, after.blocks)) return null;
  const changes = matchBlocks(before.blocks, after.blocks);
  if (!changes) return null;
  const output: Block[] = [];
  let index = 0;
  let removed: Block[] = [];
  for (const change of changes) {
    if (change.removed) {
      removed = before.blocks.slice(index, index + change.count);
      index += change.count;
    } else if (change.added) {
      for (const [offset, block] of change.value.entries()) {
        const previous = removed.length === change.count ? removed[offset] : undefined;
        const canonical = previous ? roundTrip(previous.source) : null;
        const specialized = previous ? patchChangedBlock?.(previous, block) : null;
        const patched =
          specialized ??
          (previous && canonical !== null
            ? reconcileSourcePatch(previous.source, canonical, block.source)
            : null);
        output.push({
          ...block,
          source:
            patched !== null && roundTrip(patched) === roundTrip(block.source)
              ? patched
              : block.source,
          separator: previous?.separator ?? block.separator,
        });
      }
      removed = [];
    } else {
      output.push(...before.blocks.slice(index, index + change.count));
      index += change.count;
      removed = [];
    }
  }
  const candidate = output
    .map(
      (block, position) =>
        block.source + (block.separator || (position < output.length - 1 ? '\n\n' : ''))
    )
    .join('');
  return restoreSourceEol(before.leading + candidate, original);
}
