// @vitest-environment jsdom
import { act, useEffect, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KnowledgeItem } from '@/types';
import { KnowledgeDetailPanel } from '../../components/KnowledgeDetailPanel';
import { useKnowledge, type UseKnowledgeReturn } from '../../hooks/useKnowledge';
import * as blockSource from './upstream/blockSource';
import { stubMonacoBrowserApis } from './monacoTestSupport';

vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  invoke: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

const content =
  '#  标题\r\n\r\n<details class="clipo-details" open>\r\n<summary>小节</summary>\r\n\r\n' +
  '_折叠正文_  \r\n\r\n</details>\r\n\r\n结尾  \r\n';
const item: KnowledgeItem = {
  id: 1,
  title: '笔记',
  summary: '',
  content,
  source_kind: 'manual',
  status: 'active',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  word_count: 4,
  tags: [],
};

let mount: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
type Save = ComponentProps<typeof KnowledgeDetailPanel>['onSave'];

async function render(note: KnowledgeItem | null, onSave: Save) {
  await act(async () =>
    root.render(
      <KnowledgeDetailPanel
        key={note?.id ?? 'empty'}
        item={note}
        groups={[]}
        onSave={onSave}
        onRequestTrash={() => {}}
        onRestore={async () => {}}
        onDelete={async () => {}}
      />
    )
  );
}

async function shortcut() {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true }));
  });
}

function disclosure() {
  return mount.querySelector<HTMLButtonElement>('.clipo-details-toggle')!;
}

describe('production knowledge Markdown editor', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    mount = document.createElement('div');
    document.body.append(mount);
    root = createRoot(mount);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    mount.remove();
    vi.unstubAllGlobals();
  });

  it('saves the latest disclosure state with Cmd+S and restores it with the exact Markdown body', async () => {
    let persisted = item;
    const save = vi.fn<Save>(async (params) => {
      persisted = { ...item, content: params.content! };
    });
    await render(item, save);
    expect(disclosure().getAttribute('aria-expanded')).toBe('true');
    await act(async () => {
      disclosure().click();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true }));
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(persisted.content).toBe(content.replace(' open>', '>'));
    expect(mount.textContent).toContain('knowledge.saved');

    await render(null, save);
    await render(persisted, save);
    expect(disclosure().getAttribute('aria-expanded')).toBe('false');
    await act(async () => disclosure().click());
    expect(disclosure().getAttribute('aria-expanded')).toBe('true');
    expect(mount.querySelector('.clipo-details-body em')?.textContent).toBe('折叠正文');
  });

  it('generates an editable summary from the unsaved Markdown and waits for explicit save', async () => {
    const save = vi.fn<Save>().mockResolvedValue(undefined);
    vi.mocked(invoke).mockResolvedValueOnce('这是自动生成的摘要。');
    await render(item, save);
    await act(async () => disclosure().click());
    await act(async () => {
      mount
        .querySelector<HTMLButtonElement>('button[aria-label="knowledge.generateSummary"]')
        ?.click();
    });

    const edited = content.replace(' open>', '>');
    expect(invoke).toHaveBeenCalledWith('generate_knowledge_summary', {
      title: item.title,
      content: edited,
    });
    expect(mount.querySelector('textarea')?.value).toBe('这是自动生成的摘要。');
    expect(save).not.toHaveBeenCalled();
    await shortcut();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        summary: '这是自动生成的摘要。',
        content: edited,
      })
    );
  });

  it('keeps a manually edited summary when a slower OpenCode request finishes', async () => {
    let finish!: (summary: string) => void;
    vi.mocked(invoke).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    await render(item, vi.fn<Save>().mockResolvedValue(undefined));
    await act(async () => {
      mount
        .querySelector<HTMLButtonElement>('button[aria-label="knowledge.generateSummary"]')!
        .click();
    });
    const textarea = mount.querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        textarea,
        '手动摘要'
      );
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => finish('AI 摘要'));
    expect(textarea.value).toBe('手动摘要');
    expect(mount.textContent).toContain('knowledge.summaryDraftChanged');
  });

  it('does not run exact-byte proof after typing pauses and still checks it on Save', async () => {
    const save = vi.fn<Save>().mockResolvedValue(undefined);
    await render(item, save);
    const proof = vi.spyOn(blockSource, 'readBlockSource');
    vi.useFakeTimers();
    try {
      await act(async () => {
        disclosure().click();
        await vi.advanceTimersByTimeAsync(350);
      });
      expect(mount.textContent).toContain('knowledge.unsaved');
      expect(proof.mock.calls.length).toBe(0);
      await shortcut();
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ content: content.replace(' open>', '>') })
      );
      expect(proof.mock.calls.length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
      proof.mockRestore();
    }
  });

  it('keeps a failed save dirty and does not clear a newer source edit when the retry finishes', async () => {
    stubMonacoBrowserApis();
    let finishSave!: () => void;
    const save = vi
      .fn<Save>()
      .mockRejectedValueOnce(new Error('database unavailable'))
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishSave = resolve;
          })
      );
    await render(item, save);
    const sourceButton = mount.querySelector<HTMLButtonElement>(
      'button[aria-label="knowledge.modeRaw"]'
    )!;
    await act(async () => sourceButton.click());
    const model = await act(async () => {
      const { editor } = await import('./monacoSourceRuntime');
      return vi.waitFor(() => {
        const source = mount.querySelector('.clipo-monaco-editor .monaco-editor');
        expect(source).not.toBeNull();
        const model = editor
          .getEditors()
          .find((view) => view.getDomNode() === source)
          ?.getModel();
        expect(model).toBeDefined();
        return model!;
      });
    });
    const append = (insert: string) =>
      act(async () => {
        const position = model.getPositionAt(model.getValueLength());
        model.applyEdits([
          {
            range: {
              startLineNumber: position.lineNumber,
              endLineNumber: position.lineNumber,
              startColumn: position.column,
              endColumn: position.column,
            },
            text: insert,
          },
        ]);
      });
    await append('第一次编辑');
    await shortcut();
    expect(save).toHaveBeenCalledTimes(1);
    expect(mount.textContent).toContain('knowledge.unsaved');
    await shortcut();
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({ content: content + '第一次编辑' })
    );
    await append('，保存时继续编辑');
    await act(async () => finishSave());
    expect(mount.textContent).toContain('knowledge.unsaved');
    expect(model.getValue()).toContain('第一次编辑，保存时继续编辑');
  }, 15_000);

  it('reopens the acknowledged note instead of remounting a stale list item mid-save', async () => {
    const other = { ...item, id: 2, title: '另一篇' };
    const updated = { ...item, content: content.replace(' open>', '>') };
    let finishSave!: (value: KnowledgeItem) => void;
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === 'update_knowledge_item') {
        return new Promise<KnowledgeItem>((resolve) => {
          finishSave = resolve;
        }) as ReturnType<typeof invoke>;
      }
      return Promise.resolve([updated, other]) as ReturnType<typeof invoke>;
    });
    let kb!: UseKnowledgeReturn;
    function Harness() {
      const knowledge = useKnowledge();
      useEffect(() => {
        kb = knowledge;
      }, [knowledge]);
      return (
        <KnowledgeDetailPanel
          key={knowledge.selectedItem?.id ?? 'empty'}
          item={knowledge.selectedItem}
          groups={[]}
          onSave={knowledge.updateItem}
          onRequestTrash={knowledge.archiveItem}
          onRestore={knowledge.restoreItem}
          onDelete={knowledge.deleteItem}
        />
      );
    }
    await act(async () => root.render(<Harness />));
    await act(async () => kb.setSelectedItem(item));
    await act(async () => disclosure().click());
    await shortcut();
    await act(async () => kb.setSelectedItem(other));
    await act(async () => kb.setSelectedItem(item));
    expect(kb.selectedItem?.id).toBe(other.id);

    await act(async () => finishSave(updated));
    expect(kb.selectedItem?.content).toBe(updated.content);
    expect(disclosure().getAttribute('aria-expanded')).toBe('false');
    expect(mount.textContent).toContain('knowledge.saved');
  });
});
