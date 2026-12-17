// @vitest-environment jsdom
import { act, createRef, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Editor } from '@tiptap/core';
import { expect, it, vi } from 'vitest';
import i18n from '@/i18n/react';
import {
  KnowledgeMarkdownEditor,
  type KnowledgeMarkdownEditorHandle,
} from '../../components/KnowledgeMarkdownEditor';
import { RichDocument } from './RichDocument';
import { createMarkdownCodec } from './createMarkdownExtensions';
import { stubMonacoBrowserApis } from './monacoTestSupport';

it('enables heading buttons once mounted, without a first user click in the document', async () => {
  const mount = document.createElement('div');
  document.body.append(mount);
  const root = createRoot(mount);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  try {
    await act(async () =>
      root.render(
        <RichDocument
          initialDocument={{ type: 'doc', content: [{ type: 'paragraph' }] }}
          codec={createMarkdownCodec()}
          registerFlush={() => {}}
          onOpenWikiLink={() => {}}
        />
      )
    );
    await vi.waitFor(
      async () => {
        await act(async () => {});
        const heading = mount.querySelector<HTMLButtonElement>('button[aria-label="一级标题"]');
        expect(heading?.disabled).toBe(false);
      },
      { timeout: 350 }
    );
  } finally {
    await act(async () => root.unmount());
    mount.remove();
    vi.unstubAllGlobals();
  }
});

it('keeps the formatting toolbar outside the document scrollport', async () => {
  const mount = document.createElement('div');
  document.body.append(mount);
  const root = createRoot(mount);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  try {
    await act(async () =>
      root.render(
        <KnowledgeMarkdownEditor
          ref={createRef<KnowledgeMarkdownEditorHandle>()}
          initialMarkdown={'一段正文\n\n'.repeat(60)}
          editable
          onDirtyChange={() => {}}
        />
      )
    );
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(mount.querySelector('[aria-label="编辑工具"]')).not.toBeNull();
    });
    const toolbar = mount.querySelector('[aria-label="编辑工具"]');
    const scrollport = mount.querySelector('.knowledge-markdown-scroll');
    expect(scrollport?.querySelector('.clipo-editor')).not.toBeNull();
    expect(scrollport?.contains(toolbar)).toBe(false);
  } finally {
    await act(async () => root.unmount());
    mount.remove();
    vi.unstubAllGlobals();
  }
});

it('switches modes with named icon buttons in and out of the formatting toolbar', async () => {
  const mount = document.createElement('div');
  document.body.append(mount);
  const root = createRoot(mount);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubMonacoBrowserApis();
  try {
    await act(async () =>
      root.render(
        <KnowledgeMarkdownEditor
          ref={createRef<KnowledgeMarkdownEditorHandle>()}
          initialMarkdown={'# Title\n\nOriginal Markdown\n'}
          editable
          onDirtyChange={() => {}}
        />
      )
    );
    const modeGroup = `[aria-label="${i18n.t('knowledge.editorMode')}"]`;
    const formatGroup = '[aria-label="编辑工具"]';
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(mount.querySelector(formatGroup)).not.toBeNull();
    });
    const modes = mount.querySelector(`${formatGroup} ${modeGroup}`);
    expect(modes).not.toBeNull();
    const modeButton = (label: string) => `button[aria-label="${label}"]`;
    const richLabel = i18n.t('knowledge.modeRich');
    const sourceLabel = i18n.t('knowledge.modeRaw');
    for (const label of [richLabel, sourceLabel]) {
      const button = modes?.querySelector<HTMLButtonElement>(modeButton(label));
      expect(button?.title).toBe(label);
      expect(button?.textContent).toBe('');
      expect(button?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    }
    const outlineButton = modeButton(i18n.t('knowledge.outline'));
    await act(async () => mount.querySelector<HTMLButtonElement>(outlineButton)?.click());
    expect(mount.querySelector('.markdown-outline')?.textContent).toContain('Title');
    const sourceButton = modes?.querySelector<HTMLButtonElement>(modeButton(sourceLabel));
    expect(sourceButton?.getAttribute('aria-pressed')).toBe('false');
    await act(async () => sourceButton?.click());
    expect(mount.querySelector(formatGroup)).toBeNull();
    expect(mount.querySelector(outlineButton)).toBeNull();
    expect(mount.querySelector('.markdown-outline')).toBeNull();
    await act(async () => {
      const runtime = await import('./monacoSourceRuntime');
      await vi.waitFor(() => {
        const source = mount.querySelector('.clipo-monaco-editor .monaco-editor');
        expect(source).not.toBeNull();
        expect(
          runtime.editor
            .getEditors()
            .find((editor) => editor.getDomNode() === source)
            ?.getModel()
            ?.getValue()
        ).toContain('Original Markdown');
      });
    });
    expect(
      mount.querySelector(`${modeGroup} ${modeButton(sourceLabel)}`)?.getAttribute('aria-pressed')
    ).toBe('true');
    const richButton = mount.querySelector<HTMLButtonElement>(
      `${modeGroup} ${modeButton(richLabel)}`
    );
    expect(richButton?.getAttribute('aria-pressed')).toBe('false');
    await act(async () => richButton?.click());
    expect(mount.querySelector('.clipo-editor h1')?.textContent).toBe('Title');
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(mount.querySelector('.markdown-outline')?.textContent).toContain('Title');
    });
  } finally {
    await act(async () => root.unmount());
    mount.remove();
    vi.unstubAllGlobals();
  }
});

it('moves commands into More as the content lane shrinks and keeps both mode controls outside it', async () => {
  const mount = document.createElement('div');
  document.body.append(mount);
  const root = createRoot(mount);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubMonacoBrowserApis();
  const observers: TestResizeObserver[] = [];
  class TestResizeObserver implements ResizeObserver {
    readonly elements = new Set<Element>();
    constructor(private readonly callback: ResizeObserverCallback) {
      observers.push(this);
    }
    observe(element: Element) {
      this.elements.add(element);
    }
    unobserve(element: Element) {
      this.elements.delete(element);
    }
    disconnect() {
      this.elements.clear();
    }
    resize() {
      this.callback([], this);
    }
  }
  vi.stubGlobal('ResizeObserver', TestResizeObserver);
  let width = 600;
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  const geometry = vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('clipo-format-tools')) return new DOMRect(0, 0, width, 28);
      if (this.getAttribute('aria-label') === '更多操作') return new DOMRect(0, 0, 28, 28);
      return originalRect.call(this);
    });
  try {
    await act(async () =>
      root.render(
        <KnowledgeMarkdownEditor
          ref={createRef<KnowledgeMarkdownEditorHandle>()}
          initialMarkdown={'# Example\n\nBody\n'}
          editable
          onDirtyChange={() => {}}
        />
      )
    );
    const toolbar = mount.querySelector('[aria-label="编辑工具"]')!;
    const control = (label: string) =>
      toolbar.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    await vi.waitFor(() => expect(control('插入图片')?.disabled).toBe(false));
    const resize = (next: number) =>
      act(async () => {
        width = next;
        observers.forEach((observer) => {
          if (
            [...observer.elements].some((element) =>
              element.classList.contains('clipo-format-tools')
            )
          )
            observer.resize();
        });
      });
    await resize(190);
    expect(control('粗体')).not.toBeNull();
    expect(control('插入图片')).toBeNull();
    await resize(30);
    expect(control('粗体')).toBeNull();
    const modeControls = toolbar.querySelector(`[aria-label="${i18n.t('knowledge.editorMode')}"]`);
    expect(modeControls?.querySelectorAll('button')).toHaveLength(3);
    expect(modeControls?.parentElement).toBe(toolbar);
    const more = control('更多操作');
    expect(more?.disabled).toBe(false);
    await act(async () => {
      more?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      );
    });
    const menu = document.querySelector('[role="menu"]');
    expect(menu?.textContent).toContain('插入图片');
    expect(menu?.textContent).toContain('粗体');
    expect(menu?.textContent).toContain('撤销');
    const image = [...(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])].find(
      (action) => action.textContent === '插入图片'
    );
    await act(async () => image?.click());
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const cancel = [...(dialog?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
      (button) => button.textContent?.trim() === '取消'
    );
    await act(async () => cancel?.click());
    await resize(600);
    expect(control('插入图片')).not.toBeNull();
    expect(control('粗体')).not.toBeNull();
    expect(modeControls?.querySelectorAll('button')).toHaveLength(3);
    await resize(30);
    await act(async () => control(i18n.t('knowledge.modeRaw'))?.click());
    await act(async () => {
      const runtime = await import('./monacoSourceRuntime');
      await vi.waitFor(() => {
        const source = mount.querySelector('.clipo-monaco-editor .monaco-editor');
        expect(source).not.toBeNull();
        expect(
          runtime.editor
            .getEditors()
            .find((editor) => editor.getDomNode() === source)
            ?.getModel()
            ?.getValue()
        ).toContain('Body');
      });
    });
    await act(async () =>
      mount
        .querySelector<HTMLButtonElement>(`button[aria-label="${i18n.t('knowledge.modeRich')}"]`)
        ?.click()
    );
    expect(mount.querySelector('.clipo-editor h1')?.textContent).toBe('Example');
  } finally {
    await act(async () => root.unmount());
    geometry.mockRestore();
    mount.remove();
    vi.unstubAllGlobals();
  }
});

it('mounts native node views without rebuilding the document for React portals', async () => {
  const mount = document.createElement('div');
  document.body.append(mount);
  const root = createRoot(mount);
  const rebuild = vi.spyOn(Editor.prototype, 'createNodeViews');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  try {
    const codec = createMarkdownCodec();
    const opened = codec.admit('<details open>\n<summary>标题</summary>\n\n正文\n\n</details>');
    if (opened.status !== 'rich') throw new Error(opened.reason);
    await act(async () =>
      root.render(
        <StrictMode>
          <RichDocument
            initialDocument={opened.document}
            codec={codec}
            registerFlush={() => {}}
            onOpenWikiLink={() => {}}
          />
        </StrictMode>
      )
    );
    const button = mount.querySelector<HTMLButtonElement>('.clipo-details-toggle')!;
    expect(button.getAttribute('aria-expanded')).toBe('true');
    await act(async () => button.click());
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(rebuild.mock.calls.length).toBe(0);
  } finally {
    await act(async () => root.unmount());
    rebuild.mockRestore();
    mount.remove();
    vi.unstubAllGlobals();
  }
});
