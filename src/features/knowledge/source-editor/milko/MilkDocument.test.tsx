// @vitest-environment jsdom
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import i18n from '@/i18n/react';
import {
  KnowledgeMarkdownEditor,
  type KnowledgeMarkdownEditorHandle,
} from '../../components/KnowledgeMarkdownEditor';
import { DEFAULT_PREFERENCES } from './preferences';
import type { MilkFrame } from './frame';

it('hands off one draft, guards composition and refuses to save an unverified MilkO candidate', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const mount = document.body.appendChild(document.createElement('div'));
  const root = createRoot(mount);
  const ref = createRef<KnowledgeMarkdownEditorHandle>();
  const dirty = vi.fn();
  const save = vi.fn();
  const manuscript = '# Test\r\n\r\nKeep __bold__.\r\n';
  const button = (name: string) =>
    mount.querySelector<HTMLButtonElement>('button[aria-label="' + name + '"]')!;
  try {
    await act(async () =>
      root.render(
        <KnowledgeMarkdownEditor
          ref={ref}
          editable
          initialMarkdown={manuscript}
          onDirtyChange={dirty}
          onSaveShortcut={save}
        />
      )
    );
    await act(async () => button('MilkO Markdown').click());
    const frame = mount.querySelector('iframe')!;
    expect(frame.getAttribute('src')).toBe('./milko.html');
    let host: Parameters<MilkFrame['openMilk']>[0];
    let value: string | null = null;
    const dispose = vi.fn();
    const configure = vi.fn();
    (frame.contentWindow as MilkFrame).openMilk = async (settings) => {
      host = settings;
      return { configure, read: () => value, theme: vi.fn(), setReadOnly: vi.fn(), dispose };
    };
    await act(async () => {
      frame.dispatchEvent(new Event('load'));
    });
    expect(host.markdown).toBe(manuscript);
    await act(async () => host.showDialog('options', DEFAULT_PREFERENCES));
    const dialog = document.querySelector('[data-slot="dialog-content"]')!;
    expect(dialog.querySelectorAll('[data-slot="select-trigger"]')).toHaveLength(3);
    expect(dialog.textContent).toContain('Clipo');
    expect(dialog.textContent).not.toMatch(/Orca|License/);
    await act(async () => dialog.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
    expect(configure).toHaveBeenCalledWith({ ...DEFAULT_PREFERENCES, wide: true });
    await act(async () =>
      dialog.querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')!.click()
    );
    expect(mount.querySelector('iframe')).toBe(frame);
    await act(async () => button(i18n.t('knowledge.modeRich')).click());
    expect(mount.querySelector('iframe')).toBe(frame);
    value = manuscript.replace('Test', 'Edited');
    await act(async () => {
      host.change(value);
      host.save();
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(dirty).toHaveBeenLastCalledWith(true);
    await act(async () => {
      expect(ref.current!.readForSave()).toBe(value);
    });
    await act(async () => host.recover('unverified', 'conflict'));
    await act(async () => {
      expect(ref.current!.readForSave()).toBeNull();
    });
    expect(mount.textContent).toContain('conflict');
    await act(async () => button(i18n.t('knowledge.modeRich')).click());
    expect(dispose).toHaveBeenCalledOnce();
    expect(mount.querySelector('iframe')).toBeNull();
    expect(mount.textContent).toContain('conflict');
    await act(async () => {
      expect(ref.current!.readForSave()).toBeNull();
    });
    const discard = [...mount.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('放弃候选')
    )!;
    await act(async () => discard.click());
    await act(async () => {
      host.change('late');
      expect(ref.current!.readForSave()).toBe(value);
    });
  } finally {
    await act(async () => root.unmount());
    mount.remove();
    vi.unstubAllGlobals();
  }
});
