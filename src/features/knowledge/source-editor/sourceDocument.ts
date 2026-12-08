export type SourceLineEnding = 'none' | 'lf' | 'crlf' | 'mixed';

export interface SourceDocumentBaseline {
  text: string;
  utf8Bytes: number;
  lineEnding: SourceLineEnding;
  hasTrailingNewline: boolean;
  hasTrailingWhitespace: boolean;
}

export interface SourceFidelityResult {
  exact: boolean;
  baselineBytes: number;
  currentBytes: number;
  byteDelta: number;
  lineEndingPreserved: boolean;
}

const utf8 = new TextEncoder();

export function detectSourceLineEnding(source: string): SourceLineEnding {
  const crlfCount = source.match(/\r\n/g)?.length ?? 0;
  const lfCount = (source.match(/\n/g)?.length ?? 0) - crlfCount;
  if (crlfCount > 0 && lfCount > 0) return 'mixed';
  if (crlfCount > 0) return 'crlf';
  if (lfCount > 0) return 'lf';
  return 'none';
}

export function createSourceBaseline(text: string): SourceDocumentBaseline {
  return {
    text,
    utf8Bytes: utf8.encode(text).byteLength,
    lineEnding: detectSourceLineEnding(text),
    hasTrailingNewline: /(?:\r\n|\n)$/.test(text),
    hasTrailingWhitespace: /[\t ]+(?=\r?$)/m.test(text),
  };
}

export function inspectSourceFidelity(
  baseline: SourceDocumentBaseline,
  currentText: string
): SourceFidelityResult {
  const currentBytes = utf8.encode(currentText).byteLength;
  return {
    exact: currentText === baseline.text,
    baselineBytes: baseline.utf8Bytes,
    currentBytes,
    byteDelta: currentBytes - baseline.utf8Bytes,
    lineEndingPreserved: detectSourceLineEnding(currentText) === baseline.lineEnding,
  };
}

type SourceChange = { rangeOffset: number; rangeLength: number; text: string };

export function normalizeSourceForEditor(source: string): string {
  return source.replace(/\r\n?/g, '\n');
}

function sourceOffset(offset: number, crlfOffsets: number[]): number {
  // Monaco reports offsets in its LF-only model. Count the omitted CR bytes before this position.
  let first = 0;
  let last = crlfOffsets.length;
  while (first < last) {
    const mid = (first + last) >>> 1;
    if (crlfOffsets[mid] < offset) first = mid + 1;
    else last = mid;
  }
  return offset + first;
}

export class SourceEditorBuffer {
  private source: string;
  private readonly bom: string;
  private readonly insertedEol: string;
  private readonly versions: Map<number, string> | null;

  constructor(source: string, version: number) {
    // Monaco keeps a leading BOM outside its editable model and offsets.
    this.bom = source.startsWith('\uFEFF') ? '\uFEFF' : '';
    this.source = source.slice(this.bom.length);
    const lineEnding = detectSourceLineEnding(source);
    this.insertedEol = lineEnding === 'crlf' ? '\r\n' : '\n';
    // Uniform endings are recoverable from Monaco's undo data. For mixed endings,
    // retain the exact source associated with each undoable alternative version.
    this.versions =
      lineEnding === 'mixed' || /\r(?!\n)/.test(source) ? new Map([[version, this.source]]) : null;
  }

  get text(): string {
    return this.bom + this.source;
  }

  get modelText(): string {
    return normalizeSourceForEditor(this.source);
  }

  rememberVersion(version: number) {
    this.versions?.set(version, this.source);
  }

  update(version: number, changes: readonly SourceChange[]) {
    const known = this.versions?.get(version);
    if (known !== undefined) {
      this.source = known;
      return;
    }
    const omittedOffsets = [...this.source.matchAll(/\r\n/g)].map(
      (match, index) => match.index - index
    );
    const parts: string[] = [];
    let end = 0;
    for (const { rangeOffset, rangeLength, text } of [...changes].sort(
      (a, b) => a.rangeOffset - b.rangeOffset
    )) {
      const from = sourceOffset(rangeOffset, omittedOffsets);
      parts.push(
        this.source.slice(end, from),
        normalizeSourceForEditor(text).replace(/\n/g, this.insertedEol)
      );
      end = sourceOffset(rangeOffset + rangeLength, omittedOffsets);
    }
    parts.push(this.source.slice(end));
    this.source = parts.join('');
    this.rememberVersion(version);
  }
}
