// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { KnowledgeSearchRow } from './KnowledgeItemRow';

it('highlights FTS matches without rendering markup from the note', () => {
  const snippet = '<i>note</i> <mark>甲</mark> & <mark>乙</mark> <img src="note.png">';
  const container = document.createElement('div');
  container.innerHTML = renderToStaticMarkup(
    <KnowledgeSearchRow
      result={{ id: 1, title: 'Example', snippet }}
      isSelected={false}
      onClick={() => {}}
    />
  );
  expect([...container.querySelectorAll('mark')].map((el) => el.textContent)).toEqual(['甲', '乙']);
  expect(container.querySelector('i, img')).toBeNull();
  expect(container.textContent).toContain('<i>note</i> 甲 & 乙 <img src="note.png">');
});
