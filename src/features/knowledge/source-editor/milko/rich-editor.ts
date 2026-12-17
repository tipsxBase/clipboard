import { Crepe, CrepeFeature } from '@milkdown/crepe';
import { setCodeMirrorTheme } from '@milkdown/crepe/feature/code-mirror';
import { oneDark } from '@codemirror/theme-one-dark';
import { EditorState as CodeMirrorState } from '@codemirror/state';
import { EditorView as CodeMirrorView } from '@codemirror/view';
import { editorViewCtx, parserCtx, remarkCtx, serializerCtx } from '@milkdown/kit/core';
import { uploadConfig } from '@milkdown/kit/plugin/upload';
import type { Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import { closeHistory, isHistoryTransaction, undoDepth } from '@milkdown/kit/prose/history';
import { EditorState, Plugin, TextSelection, type Transaction } from '@milkdown/kit/prose/state';
import { ReplaceAroundStep, AddMarkStep, RemoveMarkStep } from '@milkdown/kit/prose/transform';
import { $prose } from '@milkdown/kit/utils';
import { SourceBlockIndex } from './markdown/block-index';
import {
  parseObservingBlocks,
  splitMarkdownBlocks,
  splitTopLevelBlocks,
} from './markdown/markdown-blocks';
import {
  leadingFrontmatter,
  mergeSourcePreservingEdit,
  type SourceMergeResult,
} from './markdown/source-preserving-sync';
import { createMermaidPreview } from './mermaid-preview';
import { search } from 'prosemirror-search';
import { installFindBar } from './findbar';
import { installOutline } from './outline';
import { navigateToHeadingAnchor } from '../documentAnchors';
import { applyAppearance, type Preferences } from './preferences';
import { installCodeBlockIntegration } from './code-block';
import { createHtmlPreviewPlugin } from './html-preview';
import { resolveMermaidTheme } from './themes';

export interface RichEditor {
  /** Shows an outside document; rich-text edits not yet merged are superseded by it. */
  replaceMarkdown(markdown: string): void;
  setReadOnly(readOnly: boolean): void;
  /** The Markdown source of the current document, merging any pending rich-text edits first. */
  getSource(): string;
  /**
   * Merges pending rich-text edits now and reports them through `change` (or `recover`). Returns
   * whether there were any. Edits are otherwise merged once the keystroke has painted, or once a
   * held key is released, so the host must flush before anything reads or replaces its draft.
   */
  flush(): boolean;
  configure(preferences: Preferences): void;
  find(): void;
  navigate(href: string): boolean;
  destroy(): Promise<void>;
}

interface Options {
  readOnly: boolean;
  pending(): void;
  change(markdown: string): void;
  recover(markdown: string, reason: string): void;
  notice(message: string): void;
  preferences: Preferences;
}

/**
 * While a key auto-repeats (usually a held Backspace), pending edits merge at least this often.
 * Each merge reparses the document, so merging every repeat outpaces the key on larger documents.
 */
const MAX_HELD_MERGE_DELAY_MS = 1000;
/** Animation frames stop in a hidden frame; this bounds how long a merge waits for one. */
const FRAME_FALLBACK_MS = 100;

export async function mountEditor(
  root: HTMLElement,
  initial: string,
  options: Options
): Promise<RichEditor> {
  let source = initial;
  let canonicalSource: string | undefined;
  // ProseMirror history restores nodes, not the Markdown spelling they came from.
  // Track verified spellings by history group, including batched edits between flushes.
  let syncedDoc: ProseMirrorNode;
  let syncedDepth = 0;
  const depths = new WeakMap<ProseMirrorNode, number>();
  const spellings = new Map<number, { canonical: string; markdown: string }>();
  function rememberSpelling() {
    spellings.delete(syncedDepth);
    spellings.set(syncedDepth, {
      canonical: canonicalSource ?? crepe.editor.ctx.get(serializerCtx)(syncedDoc),
      markdown: source,
    });
    // Bound retained text, always keeping the immediately preceding document.
    let remaining = 2 * 1024 * 1024;
    let count = 0;
    for (const [depth, entry] of Array.from(spellings).reverse()) {
      remaining -= entry.markdown.length + entry.canonical.length;
      count++;
      if (depth !== syncedDepth && (remaining < 0 || count > 100)) spellings.delete(depth);
    }
  }
  const dropOrders = new WeakMap<ProseMirrorNode, number[]>();
  const historyDocs = new WeakSet<ProseMirrorNode>();
  /** Each document an edit produced since the last merge, oldest first. */
  let pendingDocs: ProseMirrorNode[] = [];
  let pendingSince = 0;
  let keyHeld = false;
  let mergeFrame: number | undefined;
  let mergeTimer: ReturnType<typeof setTimeout> | undefined;
  const events = new AbortController();
  let applying = true;
  let readOnly = options.readOnly;
  let disposed = false;
  let ready = false;
  let preferences = options.preferences;
  let appearance = applyAppearance(preferences);
  let diagramTheme = resolveMermaidTheme(preferences.mermaidTheme, appearance);
  const diagrams = createMermaidPreview(() => diagramTheme);
  const blockedImage =
    'data:image/svg+xml,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="280" height="70"><rect width="280" height="70" rx="6" fill="#e5e7eb"/><text x="140" y="40" text-anchor="middle" font-family="system-ui" font-size="14" fill="#374151">Image preview unavailable</text></svg>'
    );
  const imageUrl = (url: string) =>
    /^(?:data:image\/(?:png|jpeg|gif|webp|avif);|asset:\/\/localhost\/|https?:\/\/asset\.localhost\/)/i.test(
      url
    )
      ? url
      : blockedImage;
  const crepe = new Crepe({
    root,
    defaultValue: initial,
    featureConfigs: {
      [CrepeFeature.Placeholder]: { text: '输入 Markdown…', mode: 'block' },
      [CrepeFeature.CodeMirror]: {
        extensions: [
          CodeMirrorView.editable.compute(
            [CodeMirrorState.readOnly],
            (state) => !state.facet(CodeMirrorState.readOnly)
          ),
        ],
        previewOnlyByDefault: true,
        previewToggleText: (previewOnly) => (previewOnly ? '编辑源码' : '隐藏源码'),
      },
      [CrepeFeature.ImageBlock]: {
        proxyDomURL: imageUrl,
        onUpload: async () => {
          options.notice('请切换到富文本模式插入图片。');
          return '';
        },
      },
    },
  });
  // Crepe deep-fills an empty theme array with One Dark. Set the theme after
  // its feature configuration, before any code block views are mounted.
  crepe.editor.config(setCodeMirrorTheme(appearance === 'dark' ? oneDark : []));
  // The initial view and lazy node views must start read-only, before the first paint.
  crepe.setReadonly(readOnly);
  const codeBlocks = installCodeBlockIntegration(crepe.editor, diagrams, options.notice);
  const getView = () => (ready && !disposed ? crepe.editor.ctx.get(editorViewCtx) : undefined);
  const findbar = installFindBar({ getView, onUserEdit: () => {} });
  const outline = installOutline({ getView });
  findbar.setReadonly(readOnly);
  function configure(next: Preferences) {
    preferences = next;
    const nextAppearance = applyAppearance(next);
    if (ready && nextAppearance !== appearance)
      crepe.editor.action(setCodeMirrorTheme(nextAppearance === 'dark' ? oneDark : []));
    appearance = nextAppearance;
    const nextDiagramTheme = resolveMermaidTheme(next.mermaidTheme, appearance);
    if (nextDiagramTheme !== diagramTheme) {
      diagramTheme = nextDiagramTheme;
      diagrams.refresh();
    }
  }
  const canonicalize = (markdown: string) =>
    crepe.editor.action((ctx) => ctx.get(serializerCtx)(ctx.get(parserCtx)(markdown)));
  const blockIndex = new SourceBlockIndex({
    splitTopLevel: (markdown) => splitTopLevelBlocks(crepe.editor.ctx.get(remarkCtx), markdown),
    canonicalizeObserving: (markdown, knownKey) =>
      crepe.editor.action((ctx) => {
        const { result, blocks } = parseObservingBlocks(
          ctx.get(remarkCtx),
          markdown,
          ctx.get(parserCtx),
          knownKey
        );
        return { canonical: ctx.get(serializerCtx)(result), blocks };
      }),
  });

  function syncInitialDocument() {
    const view = crepe.editor.ctx.get(editorViewCtx);
    // Run appendTransaction (including the trailing cursor paragraph) before
    // the first selection can turn editor initialization into an undo step.
    view.dispatch(view.state.tr.setMeta('addToHistory', false));
    syncedDoc = view.state.doc;
    syncedDepth = undoDepth(view.state);
  }

  function replaceMarkdown(markdown: string): void {
    if (disposed) return;
    // The outside document supersedes edits not merged yet. Hosts flush before they decide to
    // replace, so normally there are none.
    cancelScheduledMerge();
    pendingDocs = [];
    applying = true;
    try {
      const view = crepe.editor.ctx.get(editorViewCtx);
      const parsed = crepe.editor.ctx.get(parserCtx)(markdown);
      source = markdown;
      canonicalSource = undefined;
      spellings.clear();
      if (parsed.eq(view.state.doc)) return;
      const anchor = Math.min(view.state.selection.anchor, parsed.content.size);
      // Clear old undo history: undo must never bring back a superseded outside document.
      view.updateState(
        EditorState.create({
          schema: view.state.schema,
          doc: parsed,
          plugins: view.state.plugins,
          selection: TextSelection.near(parsed.resolve(anchor)),
        })
      );
    } finally {
      syncInitialDocument();
      applying = false;
      findbar.syncToView();
      outline.refresh();
    }
  }

  function cancelScheduledMerge(): void {
    if (mergeFrame !== undefined) cancelAnimationFrame(mergeFrame);
    clearTimeout(mergeTimer);
    mergeFrame = mergeTimer = undefined;
  }

  function scheduleMerge(): void {
    cancelScheduledMerge();
    if (disposed || !pendingDocs.length) return;
    if (keyHeld) {
      // Merge once the key is released, and at least every MAX_HELD_MERGE_DELAY_MS while it is held.
      mergeTimer = setTimeout(
        flush,
        Math.max(0, pendingSince + MAX_HELD_MERGE_DELAY_MS - Date.now())
      );
      return;
    }
    // Let the keystroke paint first. Edits that arrive before then join the same merge.
    const hasFrames = typeof requestAnimationFrame === 'function';
    if (hasFrames) {
      mergeFrame = requestAnimationFrame(() => {
        mergeFrame = undefined;
        clearTimeout(mergeTimer);
        mergeTimer = setTimeout(flush, 0);
      });
    }
    mergeTimer = setTimeout(flush, hasFrames ? FRAME_FALLBACK_MS : 0);
  }

  // Capture the permutation before Milkdown regenerates duplicate heading IDs.
  // Matching by heading text would confuse distinct blocks with the same title.
  function rememberDrop(tr: Transaction, finalDoc: ProseMirrorNode) {
    if (tr.before.childCount !== tr.doc.childCount) return;
    const positions = new Map<ProseMirrorNode, number>();
    tr.before.forEach((node, _offset, index) => positions.set(node, index));
    const order: number[] = [];
    for (const node of tr.doc.content.content) {
      const from = positions.get(node);
      if (from === undefined) return;
      positions.delete(node);
      order.push(from);
    }
    dropOrders.set(finalDoc, order);
  }

  function movedSource(doc: ProseMirrorNode, canonical: string): string | undefined {
    const order = dropOrders.get(doc);
    if (!order || order.length !== doc.childCount || syncedDoc.childCount !== doc.childCount)
      return;
    const blocks = blockIndex.structure.splitTopLevel(source);
    if (!blocks || blocks.length !== order.length) return;
    const metadata = leadingFrontmatter(source);
    const pieces = blocks.map((block) => source.slice(block.start, block.end));
    const gaps = blocks.map((block, i) => source.slice(i ? blocks[i - 1].end : 0, block.start));
    const suffix = source.slice(blocks[blocks.length - 1].end);
    // First retain the original spacing. Moving a heading can leave two
    // paragraphs or a list and a paragraph separated by only one newline.
    // Repair only new boundaries, never the contents of any block.
    for (const separate of [false, true]) {
      let moved = '';
      for (const [i, from] of order.entries()) {
        const previous = order[i - 1];
        const neighbors = i > 0 && previous + 1 === from;
        let gap = gaps[separate && neighbors ? from : i];
        if (separate && i > 0 && !neighbors && /^(?:\r?\n)[ \t]*$/.test(gap)) {
          gap += gap.startsWith('\r') ? '\r\n' : '\n';
        }
        moved += gap + pieces[from];
      }
      moved += suffix;
      if (leadingFrontmatter(moved) !== metadata) continue;
      try {
        if (canonicalize(moved) === canonical) return moved;
      } catch {
        continue;
      }
    }
    return;
  }

  // A block conversion can change the meaning of the separators on either
  // side. Use the editor's actual block positions, not a diff of list markers.
  function convertedSource(
    doc: ProseMirrorNode,
    canonical: string,
    retry = false
  ): string | undefined {
    // Crepe adds a trailing cursor paragraph after lists. It has no source span.
    const blockCount = (node: ProseMirrorNode) =>
      node.childCount -
      (node.lastChild?.type.name === 'paragraph' && !node.lastChild.content.size ? 1 : 0);
    const count = blockCount(doc);
    if (count > syncedDoc.childCount || count < blockCount(syncedDoc)) return;
    const changed = new Set<number>();
    for (let i = 0; i < count; i++) {
      const before = syncedDoc.child(i);
      const after = doc.child(i);
      if (before.eq(after)) continue;
      const unwrap = before.type.name === 'heading' && after.type.name === 'paragraph';
      const wrap =
        before.type.name === 'paragraph' &&
        (after.type.name === 'bullet_list' || after.type.name === 'ordered_list');
      // Changing an inline mark or breaking a line can also change the
      // block syntax (e.g. ATX to Setext). Prefer the minimal diff first.
      const textEdit =
        retry &&
        before.isTextblock &&
        after.isTextblock &&
        before.textContent.replace(/\n/g, '') === after.textContent.replace(/\n/g, '');
      if (!unwrap && !wrap && !textEdit) return;
      changed.add(i);
    }
    if (!changed.size) return;
    const original = blockIndex.structure.splitTopLevel(source);
    const edited = blockIndex.structure.splitTopLevel(canonical);
    if (!original || edited?.length !== count) return;
    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    if (original.length === count - 1 && changed.has(count - 1) && blockCount(syncedDoc) < count) {
      original.push({ type: 'paragraph', key: '', start: source.length, end: source.length });
    }
    if (original.length !== count) return;
    const raw = original.map((block) => source.slice(block.start, block.end));
    for (const i of changed) {
      const block = edited[i];
      let text = canonical.slice(block.start, block.end).replace(/\n/g, eol);
      const emptyParagraph = original[i].type === 'html' && /^<br\s*\/?>$/i.test(raw[i].trim());
      if (!emptyParagraph && !['paragraph', 'heading'].includes(original[i].type)) return;
      if (block.type === 'list') {
        // Equal markers can collapse two distinct lists into a single list.
        const ordered = doc.child(i).type.name === 'ordered_list';
        const markers = ordered ? ['1.', '1)'] : ['*', '-', '+'];
        const adjacent = [raw[i - 1], raw[i + 1]].map(
          (neighbor) => neighbor?.trimStart().match(/^(?:\d{1,9})?([.)*+-])(?:\s|$)/)?.[1]
        );
        const marker = markers.find((m) => !adjacent.includes(m.slice(-1)));
        if (!marker) return;
        text = text.replace(/^(?:[-+*]|1[.)]) /, marker + ' ');
      }
      raw[i] = text;
    }
    let candidate = '';
    for (const [i, block] of original.entries()) {
      let gap = source.slice(i ? original[i - 1].end : 0, block.start);
      if (i && (changed.has(i - 1) || changed.has(i))) {
        if (!gap) gap = eol + eol;
        else if (/^\r?\n$/.test(gap)) gap += gap;
      }
      candidate += gap + raw[i];
    }
    candidate += source.slice(original[original.length - 1].end);
    if (leadingFrontmatter(candidate) !== leadingFrontmatter(source)) return;
    try {
      if (canonicalize(candidate) === canonical) return candidate;
    } catch {
      return;
    }
  }

  /** Merges one document state into the source; on success, the next merge starts from it. */
  function mergeInto(doc: ProseMirrorNode): { canonical: string; result: SourceMergeResult } {
    const canonical = crepe.editor.ctx.get(serializerCtx)(doc);
    const depth = depths.get(doc) ?? syncedDepth;
    const historical = historyDocs.has(doc);
    const entry = historical ? spellings.get(depth) : undefined;
    // A cursor paragraph appended by Crepe can make equal Markdown trees
    // differ after undo. Require the same serialized content at this depth.
    const restored = entry?.canonical === canonical ? entry : undefined;
    const exact =
      restored?.markdown ?? movedSource(doc, canonical) ?? convertedSource(doc, canonical);
    let result: SourceMergeResult =
      exact !== undefined
        ? { ok: true, markdown: exact }
        : mergeSourcePreservingEdit(
            source,
            canonical,
            canonicalize,
            canonicalSource,
            (markdown) => splitMarkdownBlocks(crepe.editor.ctx.get(remarkCtx), markdown),
            blockIndex
          );
    if (!result.ok) {
      const separated = convertedSource(doc, canonical, true);
      if (separated !== undefined) result = { ok: true, markdown: separated };
    }
    if (result.ok) {
      if (!historical) {
        for (const index of spellings.keys()) if (index > syncedDepth) spellings.delete(index);
      }
      if (syncedDepth !== depth) rememberSpelling();
      syncedDepth = depth;
      syncedDoc = doc;
      source = result.markdown;
      canonicalSource = canonical;
    }
    return { canonical, result };
  }

  function flush(): boolean {
    cancelScheduledMerge();
    const docs = pendingDocs;
    pendingDocs = [];
    if (disposed || !docs.length) return false;
    const latest = mergeInto(docs[docs.length - 1]);
    const whole = latest.result;
    if (whole.ok === true) {
      options.change(source);
      return true;
    }
    // The edits failed as a whole. Merging each keystroke would have kept every edit before the
    // first failing one and reverted from there; keep such a prefix. Bisection finds one in a few
    // merges, however many keystrokes a held key produced, and each kept state passed every check.
    let failure: { reason: string } = whole;
    let merged = -1;
    let failed = docs.length - 1;
    while (failed - merged > 1) {
      const middle = (merged + failed) >> 1;
      const attempt = mergeInto(docs[middle]).result;
      if (attempt.ok === true) {
        merged = middle;
      } else {
        failed = middle;
        failure = attempt;
      }
    }
    if (merged >= 0) options.change(source);
    options.recover(
      latest.canonical,
      failure.reason + ' The rich-text draft was kept; use Source for this edit.'
    );
    // A flush can run inside a view update or a host callback, where replacing the editor state is
    // unsafe. Restore before the next user input.
    queueMicrotask(() => {
      if (!disposed) replaceMarkdown(source);
    });
    return true;
  }

  crepe.editor.config((ctx) => {
    // The default uploader stores a temporary blob URL in Markdown. A refused upload adds no node.
    ctx.update(uploadConfig.key, (previous) => ({
      ...previous,
      uploader: async () => {
        options.notice('请切换到富文本模式插入图片。');
        return [];
      },
    }));
  });
  const isDrop = (tr: Transaction) => tr.docChanged && tr.getMeta('uiEvent') === 'drop';
  // Treat formatting and structural commands as discrete operations regardless
  // of whether they came from a keymap, toolbar or block handle.
  const independentEdit = (tr: Transaction) =>
    !isHistoryTransaction(tr) &&
    tr.getMeta('addToHistory') !== false &&
    !tr.getMeta('appendedTransaction') &&
    (isDrop(tr) ||
      tr.steps.some(
        (step) =>
          step instanceof ReplaceAroundStep ||
          step instanceof AddMarkStep ||
          step instanceof RemoveMarkStep
      ));
  crepe.editor.use($prose(() => search()));
  crepe.editor.use(
    $prose(() =>
      createHtmlPreviewPlugin({
        resolveImageUrl: imageUrl,
      })
    )
  );
  crepe.editor.use(
    $prose(
      () =>
        new Plugin({
          filterTransaction(transaction) {
            if (transaction.docChanged && readOnly && !applying) return false;
            if (independentEdit(transaction)) closeHistory(transaction);
            return true;
          },
          appendTransaction(transactions, previous, state) {
            // Heading ID synchronization dispatches another transaction outside history.
            const maintenance = transactions.every(
              (tr) => !tr.docChanged || tr.getMeta('addToHistory') === false
            );
            if (
              transactions.some(isHistoryTransaction) ||
              (maintenance && historyDocs.has(previous.doc))
            )
              historyDocs.add(state.doc);
            const drop = transactions.find(isDrop);
            if (!drop) {
              const order = dropOrders.get(previous.doc);
              if (maintenance && order) dropOrders.set(state.doc, order);
              return transactions.some(independentEdit) ? closeHistory(state.tr) : null;
            }
            rememberDrop(drop, state.doc);
            const order = dropOrders.get(state.doc);
            // The block handle lives outside ProseMirror. Native drag cleanup can
            // blur the view after handleDrop focused it. Respect any new focus target.
            requestAnimationFrame(() => {
              const view = getView();
              const frame = window.frameElement;
              if (!view || readOnly) return;
              if (
                view.state.doc !== state.doc &&
                (!order || dropOrders.get(view.state.doc) !== order)
              )
                return;
              if (frame && frame.ownerDocument.activeElement !== frame) return;
              if (document.activeElement === document.body) view.focus();
            });
            return closeHistory(state.tr);
          },
          view: () => ({
            update(view, previous) {
              findbar.refresh();
              outline.refresh();
              if (disposed || applying || readOnly || view.state.doc.eq(previous.doc)) return;
              // A merge reparses the whole document, which a held Backspace outpaces on larger files. Merge
              // after the keystroke paints, once per burst; flush() delivers early to anything that reads
              // or replaces the draft, so a save or an outside change still sees the newest keystroke.
              if (!pendingDocs.length) pendingSince = Date.now();
              if (!pendingDocs.length) options.pending();
              depths.set(view.state.doc, undoDepth(view.state));
              pendingDocs.push(view.state.doc);
              scheduleMerge();
            },
          }),
        })
    )
  );
  try {
    await crepe.create();
  } catch (error) {
    diagrams.dispose();
    findbar.dispose();
    outline.dispose();
    await crepe.destroy().catch(() => {});
    throw error;
  }
  crepe.setReadonly(readOnly);
  syncInitialDocument();
  ready = true;
  applying = false;
  codeBlocks.refreshReadOnly();
  outline.refresh();
  root.addEventListener(
    'keydown',
    (event) => {
      // An auto-repeating key holds its merge until release; any new key press ends the repeat.
      if (event.repeat !== keyHeld) {
        keyHeld = event.repeat;
        scheduleMerge();
      }
      // A shortcut may act on the document outside the editor: saving, closing, switching views.
      if (!event.repeat && (event.metaKey || event.ctrlKey)) flush();
    },
    { capture: true, signal: events.signal }
  );
  window.addEventListener(
    'keyup',
    () => {
      if (!keyHeld) return;
      keyHeld = false;
      scheduleMerge();
    },
    { capture: true, signal: events.signal }
  );
  // Focus leaving the frame precedes anything else in the host acting on it.
  window.addEventListener(
    'blur',
    () => {
      keyHeld = false;
      flush();
    },
    { signal: events.signal }
  );
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState === 'hidden') flush();
    },
    { signal: events.signal }
  );
  return {
    replaceMarkdown,
    setReadOnly(value) {
      flush(); // Edits made while writable are delivered as such.
      readOnly = value;
      crepe.setReadonly(value);
      codeBlocks.refreshReadOnly();
      findbar.setReadonly(value);
      configure(preferences);
    },
    getSource: () => {
      flush();
      return source;
    },
    flush,
    configure,
    find: () => findbar.open(),
    navigate: (href) => {
      const view = getView();
      return view ? navigateToHeadingAnchor(view, href) : false;
    },
    async destroy() {
      if (disposed) return;
      disposed = true;
      events.abort();
      cancelScheduledMerge();
      pendingDocs = [];
      diagrams.dispose();
      findbar.dispose();
      outline.dispose();
      await crepe.destroy();
    },
  };
}
