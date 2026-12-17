/** The part of Milkdown's remark processor (`remarkCtx`) the splitter uses. */
export interface MarkdownProcessor {
  parse(markdown: string): MarkdownAstNode;
  stringify(node: MarkdownAstNode): string;
}

/** The mdast shape this module relies on: a node type, child nodes, and source offsets. */
export interface MarkdownAstNode {
  type: string;
  children?: MarkdownAstNode[];
  identifier?: string;
  url?: string;
  title?: string | null;
  label?: string | null;
  referenceType?: string;
  position?: { start?: { offset?: number }; end?: { offset?: number } };
}

export interface MarkdownBlock {
  /** The mdast node type; `root` for the document itself. */
  type: string;
  /** Exact range [start, end) of this block in the Markdown that was split. */
  start: number;
  end: number;
  /**
   * Identity of the block's content: its type plus the subtree re-serialized through the same
   * processor, with list spread collapsed. Blocks split out of two different documents hold the
   * same content exactly when their keys are equal, whatever formatting each document used to write
   * it — including list tightness, which Milkdown cannot represent: it writes every bullet list
   * loose, so without the collapse no tight source list would ever match its canonical form.
   */
  key: string;
  /** Block children of a container, in absolute offsets; empty for every other block. */
  children: MarkdownBlock[];
}

export type MarkdownBlockSplitter = (markdown: string) => MarkdownBlock | undefined;

/**
 * Containers whose children are whole blocks occupying contiguous, non-overlapping source ranges,
 * so one child's bytes can be replaced without disturbing its siblings'. Table rows are indexed
 * too; their delimiter line is handled separately by the table merger.
 */
const RECURSIVE_CONTAINERS = new Set(['blockquote', 'list', 'listItem', 'table']);

/**
 * Splits Markdown into blocks carrying exact source ranges, using Milkdown's own remark processor
 * so the split recognizes exactly the syntax the editor parses (GFM tables, task lists, footnotes).
 *
 * Only `parse` runs. Milkdown's remark plugins run in `runSync`, where they synthesize and rewrite
 * nodes and so cost the source positions this module exists to report; keys stay comparable because
 * every document is split by this same function.
 *
 * Returns undefined for anything that cannot be represented as exact source ranges, so a caller
 * can fall back instead of merging against approximate offsets.
 */
export function splitMarkdownBlocks(
  processor: MarkdownProcessor,
  markdown: string
): MarkdownBlock | undefined {
  try {
    const root = processor.parse(markdown);
    const definitions = referenceDefinitions(root);
    const children = collectBlocks(processor, root, 0, markdown.length, definitions);
    if (!children) {
      return undefined;
    }
    return {
      type: 'root',
      start: 0,
      end: markdown.length,
      key: comparableKey(processor, root, definitions),
      children,
    };
  } catch {
    return undefined;
  }
}

/**
 * The parent's children as blocks. Returns undefined when any child's range is missing or out of
 * order — a level whose offsets cannot be trusted must not be merged by offset.
 */
function collectBlocks(
  processor: MarkdownProcessor,
  parent: MarkdownAstNode,
  regionStart: number,
  regionEnd: number,
  definitions: ReadonlyMap<string, MarkdownAstNode>
): MarkdownBlock[] | undefined {
  const blocks: MarkdownBlock[] = [];
  let cursor = regionStart;
  for (const child of parent.children ?? []) {
    const start = child.position?.start?.offset;
    const end = child.position?.end?.offset;
    if (
      start === undefined ||
      end === undefined ||
      start < cursor ||
      end < start ||
      end > regionEnd
    ) {
      return undefined;
    }
    blocks.push({
      type: child.type,
      start,
      end,
      key: comparableKey(processor, child, definitions),
      // An unusable nested level only costs recursion into that container, not the whole split.
      children: RECURSIVE_CONTAINERS.has(child.type)
        ? (collectBlocks(processor, child, start, end, definitions) ?? [])
        : [],
    });
    cursor = end;
  }
  return blocks;
}

function blockKey(processor: MarkdownProcessor, node: MarkdownAstNode): string {
  return `${node.type}\0${processor.stringify(node)}`;
}

/** A top-level block of a document: its exact range and a formatting-independent identity. */
export interface TopLevelBlock {
  type: string;
  start: number;
  end: number;
  /** The block's content, keyed exactly as {@link MarkdownBlock.key}. */
  key: string;
}

/** Supplies the key of a block whose bytes are already indexed, so it is not re-serialized. */
export type KnownBlockKey = (type: string, start: number, end: number) => string | undefined;

/** Node types whose content changes how other blocks parse (link references, footnote calls). */
export const DEFINITION_TYPES = new Set(['definition', 'footnoteDefinition']);

/** Top-level blocks of `markdown`, or undefined when its ranges cannot be trusted. */
export function splitTopLevelBlocks(
  processor: MarkdownProcessor,
  markdown: string
): TopLevelBlock[] | undefined {
  try {
    return topLevelBlocks(processor, processor.parse(markdown), markdown.length);
  } catch {
    return undefined;
  }
}

/**
 * Top-level blocks of an already parsed document, read before any remark transform runs over the
 * tree. Returns undefined when any child's range is missing or out of order.
 */
export function topLevelBlocks(
  processor: MarkdownProcessor,
  root: MarkdownAstNode,
  length: number,
  knownKey?: KnownBlockKey
): TopLevelBlock[] | undefined {
  const blocks: TopLevelBlock[] = [];
  const definitions = referenceDefinitions(root);
  let cursor = 0;
  for (const child of root.children ?? []) {
    const start = child.position?.start?.offset;
    const end = child.position?.end?.offset;
    if (start === undefined || end === undefined || start < cursor || end < start || end > length) {
      return undefined;
    }
    const key = knownKey?.(child.type, start, end) ?? comparableKey(processor, child, definitions);
    blocks.push({ type: child.type, start, end, key });
    cursor = end;
  }
  return blocks;
}

function comparableKey(
  processor: MarkdownProcessor,
  node: MarkdownAstNode,
  definitions: ReadonlyMap<string, MarkdownAstNode>
): string {
  // Crepe resolves references to inline links/images. Key their resolved meaning using the
  // whole document's definitions, while every range still addresses the original source bytes.
  node = resolveReferences(node, definitions);
  const spread: Array<[MarkdownAstNode & { spread?: unknown }, unknown]> = [];
  const collapse = (current: MarkdownAstNode & { spread?: unknown }) => {
    if (current.type === 'list' || current.type === 'listItem') {
      spread.push([current, current.spread]);
      current.spread = false;
    }
    current.children?.forEach(collapse);
  };
  collapse(node);
  try {
    return blockKey(processor, node);
  } finally {
    for (const [current, value] of spread) {
      current.spread = value;
    }
  }
}

function referenceDefinitions(root: MarkdownAstNode): Map<string, MarkdownAstNode> {
  const result = new Map<string, MarkdownAstNode>();
  const visit = (node: MarkdownAstNode) => {
    if (node.type === 'definition' && node.identifier !== undefined) {
      const key = node.identifier.toUpperCase();
      if (!result.has(key)) result.set(key, node); // CommonMark: the first definition wins.
    }
    node.children?.forEach(visit);
  };
  visit(root);
  return result;
}

function resolveReferences(
  node: MarkdownAstNode,
  definitions: ReadonlyMap<string, MarkdownAstNode>
): MarkdownAstNode {
  const result = {
    ...node,
    ...(node.children && {
      children: node.children.map((child) => resolveReferences(child, definitions)),
    }),
  };
  if (node.type === 'linkReference' || node.type === 'imageReference') {
    const definition = definitions.get(node.identifier?.toUpperCase() ?? '');
    if (definition) {
      result.type = node.type === 'linkReference' ? 'link' : 'image';
      result.url = definition.url;
      result.title = definition.title;
      delete result.identifier;
      delete result.label;
      delete result.referenceType;
    }
  }
  return result;
}

/**
 * Runs `parse` — Milkdown's parser, which calls `processor.parse(markdown)` before any remark
 * transform — and reports the top-level blocks of that same tree, so indexing a document costs no
 * parse of its own. `blocks` is undefined when the parser did not go through `processor` (the
 * editor's parser holds a different remark instance) or the ranges cannot be trusted.
 */
export function parseObservingBlocks<T>(
  processor: MarkdownProcessor,
  markdown: string,
  parse: (markdown: string) => T,
  knownKey?: KnownBlockKey
): { result: T; blocks: TopLevelBlock[] | undefined } {
  const target = processor as { parse?: MarkdownProcessor['parse'] };
  const hadOwnParse = Object.prototype.hasOwnProperty.call(target, 'parse');
  const ownParse = target.parse;
  const original = processor.parse;
  let blocks: TopLevelBlock[] | undefined;
  let observed = false;
  target.parse = function observingParse(this: unknown, input: string): MarkdownAstNode {
    const root = original.call(this, input);
    if (!observed && input === markdown) {
      observed = true;
      try {
        blocks = topLevelBlocks(processor, root, markdown.length, knownKey);
      } catch {
        blocks = undefined;
      }
    }
    return root;
  };
  try {
    return { result: parse(markdown), blocks };
  } finally {
    if (hadOwnParse) {
      target.parse = ownParse;
    } else {
      delete target.parse;
    }
  }
}
