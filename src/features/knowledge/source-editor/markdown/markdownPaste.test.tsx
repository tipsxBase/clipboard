// @vitest-environment jsdom
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '@/i18n/react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { stubMonacoBrowserApis } from './monacoTestSupport';
import {
  KnowledgeMarkdownEditor,
  type KnowledgeMarkdownEditorHandle,
} from '../../components/KnowledgeMarkdownEditor';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  convertFileSrc: vi.fn((path: string) => `asset://localhost${path}`),
  isTauri: () => true,
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(invoke).mockReset().mockResolvedValue('/images/pasted.png');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function openEditor(initialMarkdown = '') {
  const ref = createRef<KnowledgeMarkdownEditorHandle>();
  await act(async () => {
    root.render(
      <KnowledgeMarkdownEditor
        ref={ref}
        initialMarkdown={initialMarkdown}
        editable
        onDirtyChange={() => {}}
      />
    );
  });
  const editor = host.querySelector('.clipo-editor')!;
  expect(editor).not.toBeNull();
  return { editor, ref };
}

async function paste(editor: Element, text: string, html = '') {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: {
      getData: (type: string) => (type === 'text/plain' ? text : type === 'text/html' ? html : ''),
    },
  });
  await act(async () => {
    editor.dispatchEvent(event);
  });
}

it('renders plain clipboard Markdown immediately in the layout and saves the result as Markdown', async () => {
  const { editor, ref } = await openEditor();
  const markdown =
    '## 方案\n\n- **重点**\n- 第二项\n\n| 名称 | 状态 |\n| --- | --- |\n| 测试 | 正常 |';
  await paste(editor, markdown);
  expect(editor.querySelector('h2')?.textContent).toBe('方案');
  expect(editor.querySelectorAll('li')).toHaveLength(2);
  expect(editor.querySelector('li strong')?.textContent).toBe('重点');
  expect(editor.querySelector('table td')?.textContent).toBe('测试');
  expect(ref.current?.readForSave()).toContain('## 方案');
  expect(ref.current?.readForSave()).toContain('| 测试 | 正常 |');
});

it('retains rich HTML when the clipboard already carries the rendered version', async () => {
  const { editor } = await openEditor();
  await paste(editor, '## Plain representation', '<h3>HTML heading</h3>');
  expect(editor.querySelector('h3')?.textContent).toBe('HTML heading');
});

it('leaves Markdown punctuation literal inside an existing code block', async () => {
  const { editor } = await openEditor('```markdown\nexample\n```');
  await paste(editor, '## 字面示例');
  expect(editor.querySelector('pre code')?.textContent).toContain('## 字面示例');
  expect(editor.querySelector('h2')).toBeNull();
});

it('preserves unsupported source constructs as clipboard text', async () => {
  const { editor } = await openEditor();
  await paste(editor, '## 标题\n\n[引用][note]\n\n[note]: https://example.com');
  expect(editor.querySelector('h2')).toBeNull();
  expect(editor.textContent).toContain('[note]: https://example.com');
});

it('honors an explicit paste-as-plain-text shortcut', async () => {
  const { editor } = await openEditor();
  await act(async () => {
    editor.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'v',
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      })
    );
  });
  await paste(editor, '## 保留字面文本');
  expect(editor.querySelector('h2')).toBeNull();
  expect(editor.textContent).toBe('## 保留字面文本');
});

function imagePaste(target: Element, providedAsItem = false, html = '') {
  const bytes = new Uint8Array([137, 80, 78, 71]);
  const file = new File([bytes], '截图.png', { type: 'image/png' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer });
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: {
      files: providedAsItem ? [] : [file],
      items: providedAsItem ? [{ kind: 'file', getAsFile: () => file }] : [],
      getData: (type: string) => (type === 'text/html' ? html : ''),
    },
  });
  return target.dispatchEvent(event);
}

it('uploads a pasted screenshot and saves a local Markdown image reference', async () => {
  const { editor, ref } = await openEditor();
  await act(async () => {
    expect(imagePaste(editor)).toBe(false);
  });
  expect(invoke).toHaveBeenCalledWith('upload_editor_image', {
    data: [137, 80, 78, 71],
    extension: 'png',
  });
  expect(convertFileSrc).toHaveBeenCalledWith('/images/pasted.png');
  expect(editor.querySelector('img[src]')?.getAttribute('src')).toBe(
    'asset://localhost/images/pasted.png'
  );
  expect(ref.current?.readForSave()).toContain('![截图](asset://localhost/images/pasted.png)');
});

it('inserts the pasted image as Markdown at the Monaco cursor', async () => {
  stubMonacoBrowserApis();
  const { ref } = await openEditor('说明');
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(`button[aria-label="${i18n.t('knowledge.modeRaw')}"]`)
      ?.click()
  );
  const { editor } = await import('./monacoSourceRuntime');
  const instance = await vi.waitFor(() => {
    const source = host.querySelector('.clipo-monaco-editor .monaco-editor');
    const instance = editor.getEditors().find((view) => view.getDomNode() === source);
    expect(instance).toBeDefined();
    return instance!;
  });
  await act(async () => instance.setPosition({ lineNumber: 1, column: 3 }));
  await act(async () => {
    expect(imagePaste(instance.getDomNode()!, true)).toBe(false);
  });
  expect(ref.current?.readForSave()).toBe('说明![截图](asset://localhost/images/pasted.png)');
});

it('keeps mixed rich text when the clipboard also contains an image file', async () => {
  const { editor } = await openEditor();
  await act(async () => {
    imagePaste(editor, false, '<p>备注 <img src="https://example.com/chart.png"></p>');
  });
  expect(editor.textContent).toContain('备注');
  expect(editor.querySelector('img[src]')?.getAttribute('src')).toBe('https://example.com/chart.png');
  expect(invoke).not.toHaveBeenCalled();
});

it('does not insert a pending image after intervening edits', async () => {
  let finish!: (path: string) => void;
  vi.mocked(invoke).mockReturnValueOnce(
    new Promise<string>((resolve) => {
      finish = resolve;
    })
  );
  const { editor, ref } = await openEditor();
  await act(async () => {
    imagePaste(editor);
  });
  await act(async () => expect(ref.current?.readForSave()).toBeNull());
  await paste(editor, '后来输入的文字');
  await act(async () => finish('/images/pasted.png'));
  expect(editor.querySelector('img[src]')).toBeNull();
  expect(ref.current?.readForSave()).toContain('后来输入的文字');
  expect(host.textContent).toContain(i18n.t('knowledge.editorImagePastePositionChanged'));
});
