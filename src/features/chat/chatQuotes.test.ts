// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { encodeChatQuotes, parseChatQuotes, splitChatQuotes } from './chatQuotes';
import { encodeChatSources, splitChatSources } from './chatSources';
import { readChatQuoteSelection } from './chatQuoteSelection';

describe('chat quote wire format', () => {
  it('preserves quotes and comments as separate text fields alongside source links', () => {
    const quotedText = 'Explain `a < b`\n\nClipo source references (read by ID):\n/?clipboard=54';
    const prompt = encodeChatSources(
      encodeChatQuotes('Follow up', [{ id: 'draft-quote', text: quotedText, comment: 'Why?' }]),
      [{ kind: 'knowledge', id: 12 }]
    );
    const decoded = splitChatSources(prompt);

    expect(decoded.sources).toEqual([{ kind: 'knowledge', id: 12 }]);
    expect(splitChatQuotes(decoded.text)).toEqual({
      text: 'Follow up',
      quotes: [{ id: 'saved-0', text: quotedText, comment: 'Why?' }],
    });
    expect(prompt).not.toContain('draft-quote');
  });

  it('restores quote-only input after the text API trims it', () => {
    const prompt = encodeChatQuotes('', [{ id: 'draft-quote', text: 'A quote' }]);
    expect(splitChatQuotes(prompt.trim())).toEqual({
      text: '',
      quotes: [{ id: 'saved-0', text: 'A quote' }],
    });
  });

  it('keeps old or malformed messages intact', () => {
    const text = 'Keep this\n\nClipo quoted conversation excerpts (JSON):\n[{"quote":42}]';
    expect(splitChatQuotes(text)).toEqual({ text, quotes: [] });
  });

  it('retains valid ordered local quotes even when stored entries are invalid or duplicated', () => {
    expect(
      parseChatQuotes([
        { id: 'first', text: 'A paragraph' },
        { id: 'first', text: 'Duplicate' },
        { id: 'invalid', text: false },
        { id: 'second', text: 'Second paragraph', comment: 'What about this?' },
      ])
    ).toEqual([
      { id: 'first', text: 'A paragraph' },
      { id: 'second', text: 'Second paragraph', comment: 'What about this?' },
    ]);
  });
});

describe('assistant Markdown quote selection', () => {
  it('keeps partial inline and multiline code text while skipping controls and other messages', () => {
    const timeline = document.createElement('div');
    timeline.innerHTML = `
      <p>Earlier user message</p>
      <div data-chat-markdown><p>Read <strong>this</strong> explanation.</p>
        <div data-chat-markdown-control>Copy code</div>
        <pre><code>fn main() {\n    answer()\n}</code></pre>
      </div>
      <div><button>Regenerate response</button></div>
      <div data-chat-markdown><p>More context in the next answer.</p></div>
    `;
    document.body.append(timeline);
    const selection = window.getSelection()!;
    const range = document.createRange();
    range.setStart(timeline.querySelector('strong')!.firstChild!, 2);
    range.setEnd(timeline.querySelector('[data-chat-markdown]:last-child p')!.firstChild!, 12);
    selection.removeAllRanges();
    selection.addRange(range);

    expect(readChatQuoteSelection(selection, timeline)?.text).toBe(
      'is explanation.\nfn main() {\n    answer()\n}\n\nMore context'
    );

    timeline.remove();
    selection.removeAllRanges();
  });

  it('ignores a selection that contains only user text', () => {
    const timeline = document.createElement('div');
    timeline.textContent = 'Unquoted user message';
    document.body.append(timeline);
    const selection = window.getSelection()!;
    selection.selectAllChildren(timeline);

    expect(readChatQuoteSelection(selection, timeline)).toBeUndefined();

    timeline.remove();
    selection.removeAllRanges();
  });
});
