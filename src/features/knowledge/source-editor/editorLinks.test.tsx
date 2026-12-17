// @vitest-environment jsdom
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openUrl } from '@tauri-apps/plugin-opener';
import {
  KnowledgeMarkdownEditor,
  type KnowledgeMarkdownEditorHandle,
} from '../components/KnowledgeMarkdownEditor';
import type { MilkFrame } from './milko/frame';

vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  isTauri: () => true,
  invoke: vi.fn().mockResolvedValue(undefined),
}));

let mount: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks();
  mount = document.body.appendChild(document.createElement('div'));
  root = createRoot(mount);
});

afterEach(async () => {
  await act(async () => root.unmount());
  mount.remove();
  vi.unstubAllGlobals();
});

const url = 'https://example.org/article?x=1#section';
const markdown = '[示例](' + url + ')';

it.each(['rich', 'milk'])('routes web links without mutating the %s draft', async (mode) => {
  const ref = createRef<KnowledgeMarkdownEditorHandle>();
  const dirty = vi.fn();
  const render = (editable: boolean) =>
    act(async () => {
      root.render(
        <KnowledgeMarkdownEditor
          ref={ref}
          initialMarkdown={markdown}
          editable={editable}
          onDirtyChange={dirty}
        />
      );
    });
  await render(true);
  let anchor = mount.querySelector<HTMLAnchorElement>('.clipo-editor a')!;
  if (mode === 'milk') {
    await act(async () =>
      mount.querySelector<HTMLButtonElement>('[aria-label="MilkO Markdown"]')!.click()
    );
    const frame = mount.querySelector('iframe')!;
    const page = frame.contentWindow as MilkFrame;
    page.openMilk = async () => {
      anchor = page.document.createElement('a');
      anchor.href = url;
      anchor.innerHTML = '<strong>示例</strong>';
      const article = page.document.createElement('html');
      page.document.append(article);
      article.append(anchor);
      return {
        configure: vi.fn(),
        read: () => markdown,
        theme: vi.fn(),
        setReadOnly: vi.fn(),
        dispose: vi.fn(),
      };
    };
    await act(async () => {
      frame.dispatchEvent(new Event('load'));
    });
  }
  const target = anchor.firstElementChild ?? anchor;
  const fire = (type: string, keys: MouseEventInit = {}) =>
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...keys }));
  fire('mouseover');
  const hint = () => mount.querySelector('.editor-link-hint')?.textContent;
  expect(hint()).toContain(url);
  expect(hint()).toMatch(/Ctrl|⌘/);
  fire('mouseout');
  expect(hint()).toBeUndefined();
  expect(fire('click')).toBe(false);
  expect(openUrl).not.toHaveBeenCalled();
  fire('click', { metaKey: true });
  fire('click', { ctrlKey: true });
  expect(openUrl).toHaveBeenCalledTimes(2);
  expect(openUrl).toHaveBeenCalledWith(url);
  expect(ref.current!.readForSave()).toBe(markdown);
  await render(false);
  fire('mouseover');
  expect(hint()).toContain('单击打开');
  expect(hint()).not.toMatch(/Ctrl|⌘/);
  fire('click');
  expect(openUrl).toHaveBeenCalledTimes(3);
  expect(dirty).not.toHaveBeenCalledWith(true);
  await act(async () => root.render(null));
  fire('click');
  expect(openUrl).toHaveBeenCalledTimes(3);
});

it('prevents in-app navigation and never dispatches unsupported destinations', async () => {
  await act(async () =>
    root.render(
      <KnowledgeMarkdownEditor
        ref={createRef<KnowledgeMarkdownEditorHandle>()}
        initialMarkdown={markdown}
        editable={false}
        onDirtyChange={() => {}}
      />
    )
  );
  const anchor = mount.querySelector<HTMLAnchorElement>('.clipo-editor a')!;
  for (const href of [
    '#intro',
    '../file',
    '//example.com',
    'file:///local',
    'javascript:void(0)',
    'https://user@example.org',
    'https://',
  ]) {
    anchor.setAttribute('href', href);
    expect(anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(
      false
    );
  }
  expect(openUrl).not.toHaveBeenCalled();
});

it.each([true, false])(
  'navigates table fragments in rich text without editing (editable=%s)',
  async (editable) => {
    const source = [
      '| 目录 |\n| --- |\n| [上篇](#mini) |\n| [下一节](#next) |',
      '<a id="mini"></a>',
      '## 上篇',
      '**示例 `code`**',
      '## Next',
    ].join('\n\n');
    const ref = createRef<KnowledgeMarkdownEditorHandle>();
    const dirty = vi.fn();
    await act(async () =>
      root.render(
        <KnowledgeMarkdownEditor
          ref={ref}
          initialMarkdown={source}
          editable={editable}
          onDirtyChange={dirty}
        />
      )
    );
    const editor = mount.querySelector('.clipo-editor')!;
    expect(editor.querySelector('strong code')?.textContent).toBe('code');
    for (const [index, id] of ['mini', 'next'].entries()) {
      const link = editor.querySelector<HTMLAnchorElement>(`a[href="#${id}"]`)!;
      const heading = editor.querySelectorAll('h2')[index];
      heading.scrollIntoView = vi.fn();
      await act(async () => {
        expect(
          link.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
        ).toBe(false);
        link.click();
      });
      expect(heading.scrollIntoView).toHaveBeenCalledWith({ block: 'start' });
    }
    expect(openUrl).not.toHaveBeenCalled();
    expect(dirty).not.toHaveBeenCalledWith(true);
    expect(ref.current!.readForSave()).toBe(source);
  }
);
