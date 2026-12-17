// @vitest-environment jsdom
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import i18n from '@/i18n/react';
import {
  KnowledgeMarkdownEditor,
  type KnowledgeMarkdownEditorHandle,
} from '../../components/KnowledgeMarkdownEditor';

it('navigates duplicate headings, folds skipped levels and filters without changing the draft', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const mount = document.body.appendChild(document.createElement('div'));
  const root = createRoot(mount);
  const handle = createRef<KnowledgeMarkdownEditorHandle>();
  const dirty = vi.fn();
  const markdown = '# 说明\n\n### 步骤\n\n#### 备注\n\n# 说明\n\n```md\n# 示例代码\n```\n';
  const find = (selector: string) => mount.querySelector<HTMLButtonElement>(selector)!;
  const click = async (button: HTMLButtonElement) => act(async () => button.click());
  try {
    await act(async () =>
      root.render(
        <KnowledgeMarkdownEditor
          ref={handle}
          initialMarkdown={markdown}
          editable
          onDirtyChange={dirty}
        />
      )
    );
    const trigger = find('button[aria-label="' + i18n.t('knowledge.outline') + '"]');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    await click(trigger);
    const nav = mount.querySelector('nav.markdown-outline')!;
    expect(nav.textContent).not.toContain('示例代码');
    const titles = () =>
      [...nav.querySelectorAll('button[title]:not([aria-pressed])')].map((b) => b.textContent);
    expect(titles()).toEqual(['说明', '步骤', '备注', '说明']);
    const toggle = find('nav [aria-expanded]');
    await click(toggle);
    expect(titles()).toEqual(['说明', '说明']);
    await click(toggle);
    await click(find('nav [aria-pressed]:nth-of-type(3)'));
    expect(titles()).toEqual(['说明', '步骤', '说明']);
    const second = mount.querySelectorAll<HTMLElement>('.clipo-editor h1')[1];
    second.getBoundingClientRect = () => new DOMRect(0, 400, 200, 30);
    await click(nav.querySelectorAll<HTMLButtonElement>('[title="说明"]')[1]);
    expect(mount.querySelector('.knowledge-markdown-scroll')!.scrollTop).toBe(388);
    expect(nav.querySelector('[aria-current]')).toBe(nav.querySelectorAll('[title="说明"]')[1]);
    await click(find('nav [aria-label="' + i18n.t('knowledge.closeOutline') + '"]'));
    expect(mount.querySelector('.markdown-outline')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    await act(async () => {
      expect(handle.current!.readForSave()).toBe(markdown);
    });
    expect(dirty).not.toHaveBeenCalledWith(true);
  } finally {
    await act(async () => root.unmount());
    mount.remove();
    vi.unstubAllGlobals();
  }
});
