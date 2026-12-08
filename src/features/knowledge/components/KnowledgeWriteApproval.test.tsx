import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { KnowledgeWriteApproval } from './KnowledgeWriteApproval';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

test('shows the complete before and after as text, not interpreted markup', () => {
  const html = renderToStaticMarkup(
    <KnowledgeWriteApproval
      preview={{
        id: 'request-1',
        turn: 1,
        operation: {
          kind: 'update_knowledge',
          id: 3,
          title: 'Example note',
          original: 'Original value',
          content: '<img src=x onerror=alert(1)>',
        },
      }}
      onReply={() => undefined}
    />
  );
  expect(html).toContain('Original value');
  expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  expect(html).not.toContain('<img');
  expect(html).toContain('chat.approval.update_knowledge.confirm');
  expect(html).toContain('chat.approval.decline');
});
