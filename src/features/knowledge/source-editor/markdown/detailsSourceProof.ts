import type { Node } from '@tiptap/pm/model';
import type { Token } from 'marked';
import { blockBytesPreserved, readBlockSource, reconcileBlockSource } from './upstream/blockSource';
import { readDetailsSource, withDetailsOpen } from './upstream/detailsMarkdown';
import { reconcileSourcePatch } from './upstream/sourceReconcile';

type SourceBlock = { source: string; node: Node };
const isFold = (block: SourceBlock) => block.node.type.name === 'details';

export function createDetailsSourceProof(
  parse: (source: string) => Node,
  lex: (source: string) => Token[],
  roundTrip: (source: string) => string | null
) {
  const read = (source: string) => readBlockSource(source, parse, lex);

  function bodyPreserved(a: string, b: string): boolean {
    if (a === b) return true;
    const before = read(a);
    const after = read(b);
    return !!before && !!after && blockBytesPreserved(before, after, check);
  }

  function check(previous: SourceBlock, next: SourceBlock): boolean {
    if (!isFold(previous) || !isFold(next)) return true;
    const a = readDetailsSource(previous.source);
    const b = readDetailsSource(next.source);
    if (!a || !b || a.attrs.variant !== b.attrs.variant || a.closing !== b.closing) return false;
    if (
      a.attrs.open === b.attrs.open ? a.opening !== b.opening : a.closedOpening !== b.closedOpening
    ) {
      return false;
    }
    if (a.body && !b.body) {
      if (a.beforeBody + a.afterBody !== b.beforeBody + b.afterBody) return false;
    } else {
      const separator = !a.body && b.body ? a.afterBody || '\n' : a.afterBody;
      if (a.beforeBody !== b.beforeBody || separator !== b.afterBody) return false;
    }
    if (previous.node.child(0).eq(next.node.child(0)) && a.summary !== b.summary) return false;
    return previous.node.child(1).eq(next.node.child(1))
      ? a.body === b.body
      : bodyPreserved(a.body, b.body);
  }

  function patch(previous: SourceBlock, next: SourceBlock): string | null {
    if (!isFold(previous) || !isFold(next)) return null;
    const a = readDetailsSource(previous.source);
    const b = readDetailsSource(next.source);
    if (!a || !b || a.attrs.variant !== b.attrs.variant) return null;
    let body = a.body;
    if (!previous.node.child(1).eq(next.node.child(1))) {
      const before = roundTrip(a.body);
      const after = roundTrip(b.body);
      if (before === null || after === null) return null;
      const textPatch = reconcileSourcePatch(a.body, before, after);
      if (
        textPatch !== null &&
        roundTrip(textPatch) === after &&
        bodyPreserved(a.body, textPatch)
      ) {
        body = textPatch;
      } else {
        const old = read(a.body);
        const edited = read(b.body);
        const reconstructed =
          old && edited && reconcileBlockSource(old, edited, a.body, roundTrip, patch);
        if (
          reconstructed == null ||
          roundTrip(reconstructed) !== after ||
          !bodyPreserved(a.body, reconstructed)
        ) {
          return null;
        }
        body = reconstructed;
      }
    }
    const title = previous.node.child(0).eq(next.node.child(0)) ? a.summary : b.summary;
    const separator = !a.body && body ? a.afterBody || '\n' : a.afterBody;
    return withDetailsOpen(a, b.attrs.open) + title + a.beforeBody + body + separator + a.closing;
  }

  return { check, patch };
}
