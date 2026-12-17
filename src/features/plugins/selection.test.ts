// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { stubMonacoBrowserApis } from '@/features/knowledge/source-editor/markdown/monacoTestSupport';
import { richSelection, sourceSelection } from './selection';

afterEach(() => vi.unstubAllGlobals());

it('checks a plain rich range and undoes only the replacement', () => {
  const editor = new Editor({
    extensions: [StarterKit],
    content: '<p>abc def</p><p><strong>ghi</strong></p>',
  });
  try {
    editor.commands.setTextSelection({ from: 1, to: 4 });
    const capture = () => richSelection(editor, () => false);
    const old = capture()!;
    expect(old.text).toBe('abc');
    editor.commands.setTextSelection({ from: 5, to: 8 });
    expect(old.replace('ABC')).toBe(false);
    expect(capture()!.replace('DEF')).toBe(true);
    expect(editor.getHTML()).toContain('abc DEF');
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getHTML()).toContain('abc def');
    editor.commands.setTextSelection({ from: 10, to: 13 });
    expect(capture()).toBeNull();
    editor.commands.setTextSelection({ from: 1, to: 13 });
    expect(capture()).toBeNull();
  } finally {
    editor.destroy();
  }
});

// Load Monaco once during setup so cold module initialization is separate from editing.
beforeAll(async () => {
  stubMonacoBrowserApis();
  await import('@/features/knowledge/source-editor/markdown/monacoSourceRuntime');
});

it('rechecks the Monaco selection and version and preserves undo history', async () => {
  stubMonacoBrowserApis();
  const { editor } = await import('@/features/knowledge/source-editor/markdown/monacoSourceRuntime');
  const el = document.body.appendChild(document.createElement('div'));
  const instance = editor.create(el, {
    value: 'abc def',
    language: 'markdown',
    occurrencesHighlight: 'off',
  });
  try {
    instance.setSelection({ startLineNumber: 1, endLineNumber: 1, startColumn: 1, endColumn: 4 });
    const capture = () => sourceSelection(instance, () => false);
    const first = capture()!;
    expect(first.text).toBe('abc');
    instance.setSelection({ startLineNumber: 1, endLineNumber: 1, startColumn: 5, endColumn: 8 });
    expect(first.replace('ABC')).toBe(false);
    const current = capture()!;
    expect(current.replace('DEF')).toBe(true);
    expect(instance.getValue()).toBe('abc DEF');
    instance.trigger('test', 'undo', null);
    expect(instance.getValue()).toBe('abc def');
    expect(current.replace('DEF')).toBe(false);
    expect(sourceSelection(instance, () => true)).toBeNull();
  } finally {
    instance.dispose();
    el.remove();
  }
});
