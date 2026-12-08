import { Tokenizer } from 'marked';

function blockMarker(source: string, start = 0): string | undefined {
  let offset = start;
  while (offset < start + 3 && source[offset] === ' ') offset += 1;
  return source[offset];
}

// Like Orca's Marked facade, avoid a full rule when its required marker is absent.
// These are necessary prefixes for the pinned Marked 17 block rules, not parsers.
export class MarkdownBlockTokenizer extends Tokenizer {
  private mayHaveSetext = true;

  withBlockSource<T>(source: string, tokenize: () => T): T {
    const enclosing = this.mayHaveSetext;
    // Marked consumes suffixes of this source. Nested blocks establish their own scope
    // after indentation/quote stripping, so their underlines are checked independently.
    this.mayHaveSetext = this.options.pedantic || /\n {0,3}(?:=+|-+) *(?:\n|$)/.test(source);
    try {
      return tokenize();
    } finally {
      this.mayHaveSetext = enclosing;
    }
  }

  html(source: string) {
    if (this.options.pedantic || blockMarker(source) === '<') return super.html(source);
  }

  blockquote(source: string) {
    if (this.options.pedantic || blockMarker(source) === '>') return super.blockquote(source);
  }

  hr(source: string) {
    const marker = blockMarker(source);
    if (this.options.pedantic || marker === '-' || marker === '*' || marker === '_') {
      return super.hr(source);
    }
  }

  table(source: string) {
    if (this.options.pedantic) return super.table(source);
    const firstBreak = source.indexOf('\n');
    if (firstBreak === -1) return undefined;
    const marker = blockMarker(source, firstBreak + 1);
    if (marker === '|' || marker === ':' || marker === '-') return super.table(source);
  }

  lheading(source: string) {
    if (this.mayHaveSetext) return super.lheading(source);
  }
}
