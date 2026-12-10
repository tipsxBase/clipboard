// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { findChatTimelineRanges, moveChatTimelineFind } from './chatTimelineFind';

describe('conversation find', () => {
  it('finds text across inline Markdown nodes and skips controls and thinking', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <p data-chat-find-text>Discuss local notes.</p>
      <div data-chat-markdown><p>Review <em>local</em> notes, then local notes again.</p>
        <button>local notes</button><div data-chat-markdown-control>local notes</div>
      </div>
      <div data-chat-find-skip><div data-chat-markdown><p>local notes</p></div></div>
    `;

    const hits = findChatTimelineRanges(root, '  LOCAL notes  ');

    expect(hits.map((hit) => hit.toString())).toEqual([
      'local notes',
      'local notes',
      'local notes',
    ]);
    expect(hits[1].startContainer.parentElement?.tagName).toBe('EM');
    expect(hits[1].endContainer.parentElement?.tagName).toBe('P');
  });

  it('keeps Unicode offsets and treats punctuation literally', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p data-chat-find-text>İ? [A+B] and [a+b]</p>';

    expect(findChatTimelineRanges(root, '[a+b]').map((hit) => hit.toString())).toEqual([
      '[A+B]',
      '[a+b]',
    ]);
  });

  it('excludes closed detail content and keeps visible summary text', () => {
    const root = document.createElement('div');
    root.innerHTML = `<div data-chat-markdown>
      <details><summary>Local notes</summary><p>Local notes are folded.</p></details>
      <details open><summary>More</summary><p>Local notes are visible.</p></details>
    </div>`;

    expect(findChatTimelineRanges(root, 'local notes')).toHaveLength(2);
  });

  it('wraps in either direction and keeps a stable empty result', () => {
    expect(moveChatTimelineFind(2, 3, 1)).toBe(0);
    expect(moveChatTimelineFind(0, 3, -1)).toBe(2);
    expect(moveChatTimelineFind(0, 0, 1)).toBe(0);
  });
});
