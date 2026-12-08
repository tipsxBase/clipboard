import { describe, expect, it } from 'vitest';
import {
  SourceEditorBuffer,
  createSourceBaseline,
  detectSourceLineEnding,
  inspectSourceFidelity,
} from './sourceDocument';

describe('source document ownership', () => {
  it('reads the exact source document including CRLF and trailing whitespace', () => {
    const source = '# 标题\r\n\r\n尾随空格  \r\n';
    const baseline = createSourceBaseline(source);
    expect(new SourceEditorBuffer(source, 1).text).toBe(source);
    expect(baseline).toMatchObject({
      lineEnding: 'crlf',
      hasTrailingNewline: true,
      hasTrailingWhitespace: true,
    });
  });

  it('reports exact UTF-8 byte fidelity and local edits without normalization', () => {
    const baseline = createSourceBaseline('中文\r\nline  \r\n');
    const unchanged = inspectSourceFidelity(baseline, baseline.text);
    const changed = inspectSourceFidelity(baseline, '中文!\r\nline  \r\n');

    expect(unchanged).toMatchObject({ exact: true, byteDelta: 0, lineEndingPreserved: true });
    expect(changed).toMatchObject({ exact: false, byteDelta: 1, lineEndingPreserved: true });
  });

  it('distinguishes LF, CRLF, mixed, and documents without line breaks', () => {
    expect(detectSourceLineEnding('one')).toBe('none');
    expect(detectSourceLineEnding('one\ntwo')).toBe('lf');
    expect(detectSourceLineEnding('one\r\ntwo')).toBe('crlf');
    expect(detectSourceLineEnding('one\r\ntwo\nthree')).toBe('mixed');
  });

  it('preserves mixed line endings when opening a source document', () => {
    const source = 'one\r\ntwo\nthree\r\n';
    expect(new SourceEditorBuffer(source, 1).text).toBe(source);
  });
});

describe('Monaco source buffer', () => {
  it('restores mixed line endings after edits on different sides of CRLF', () => {
    const source = '中😀\r\nsecond\nthird  \r\n';
    const buffer = new SourceEditorBuffer(source, 1);
    expect(buffer.modelText).toBe('中😀\nsecond\nthird  \n');
    expect(buffer.text).toBe(source);

    buffer.update(2, [
      { rangeOffset: 11, rangeLength: 0, text: 'first\n' },
      { rangeOffset: 3, rangeLength: 0, text: '!' },
    ]);
    expect(buffer.text).toBe('中😀!\r\nsecond\nfirst\nthird  \r\n');
  });

  it('restores the original separators on undo and the edited ones on redo', () => {
    const buffer = new SourceEditorBuffer('one\r\ntwo\n', 1);
    buffer.update(2, [{ rangeOffset: 3, rangeLength: 1, text: '' }]);
    expect(buffer.text).toBe('onetwo\n');
    buffer.update(1, [{ rangeOffset: 3, rangeLength: 0, text: '\n' }]);
    expect(buffer.text).toBe('one\r\ntwo\n');
    buffer.update(2, [{ rangeOffset: 3, rangeLength: 1, text: '' }]);
    expect(buffer.text).toBe('onetwo\n');
  });

  it('keeps CRLF when pasting into a CRLF document and preserves trailing whitespace', () => {
    const buffer = new SourceEditorBuffer('one\r\n', 1);
    buffer.update(2, [{ rangeOffset: 4, rangeLength: 0, text: 'two  \nthree\n' }]);
    expect(buffer.text).toBe('one\r\ntwo  \r\nthree\r\n');
  });
});

it('keeps a UTF-8 BOM outside Monaco offsets and saves it before the edited Markdown', () => {
  const buffer = new SourceEditorBuffer('\uFEFF# title\r\n', 1);
  expect(buffer.modelText).toBe('# title\n');
  buffer.update(2, [{ rangeOffset: 0, rangeLength: 0, text: '!' }]);
  expect(buffer.text).toBe('\uFEFF!# title\r\n');
});
