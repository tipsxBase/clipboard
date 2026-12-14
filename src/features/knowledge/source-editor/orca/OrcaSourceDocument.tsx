import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { editor as Monaco } from 'monaco-editor';
import { useDarkMode } from '@/hooks/useDarkMode';
import { useTranslation } from 'react-i18next';
import { SourceEditorBuffer } from '../sourceDocument';
import { editorImageMarkdown } from './editorMedia';
import { sourceSelection, type CaptureSelection } from '@/features/plugins/selection';
import { useClipboardImagePaste } from './useClipboardImagePaste';

export function OrcaSourceDocument({
  initialMarkdown,
  editable = true,
  onEdit,
  onPasteNotice,
  registerSelection,
  registerFlush,
}: {
  initialMarkdown: string;
  editable?: boolean;
  onEdit: (markdown: string) => void;
  onPasteNotice?: (notice?: string) => void;
  registerSelection?: (capture: CaptureSelection | null) => void;
  registerFlush: (getSource: (() => string | null) | null) => void;
}) {
  const { t } = useTranslation();
  const mount = useRef<HTMLDivElement>(null);
  const view = useRef<Monaco.IStandaloneCodeEditor>(null);
  const setTheme = useRef<typeof Monaco.setTheme>(null);
  const dark = useDarkMode();
  const [initial] = useState(initialMarkdown);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const settings = useEffectEvent(() => ({ dark, editable }));
  const reportEdit = useEffectEvent(onEdit);
  const { handleImagePaste, pending: pastePending } = useClipboardImagePaste(onPasteNotice);
  const pasteImage = useEffectEvent(handleImagePaste);

  useEffect(() => {
    let disposed = false;
    let composing = false;
    let buffer: SourceEditorBuffer | undefined;
    let model: Monaco.ITextModel | undefined;
    const subscriptions: Array<{ dispose(): void }> = [];
    registerFlush(() => (composing || pastePending.current ? null : (buffer?.text ?? initial)));

    const setup = async () => {
      const { editor } = await import('./monacoSourceRuntime');
      if (disposed || !mount.current) return;
      model = editor.createModel('', 'markdown');
      const document = model;
      const source = new SourceEditorBuffer(initial, document.getAlternativeVersionId());
      document.setValue(source.modelText);
      document.setEOL(editor.EndOfLineSequence.LF);
      source.rememberVersion(document.getAlternativeVersionId());
      buffer = source;
      const appearance = settings();

      // Orca v1.4.287 uses a Monaco model per mounted Markdown source pane.
      const container = mount.current;
      const instance = editor.create(container, {
        model: document,
        theme: appearance.dark ? 'vs-dark' : 'vs',
        readOnly: !appearance.editable,
        automaticLayout: true,
        wordWrap: 'on',
        lineNumbers: 'on',
        renderLineHighlight: 'line',
        occurrencesHighlight: 'off',
        tabSize: 2,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        dropIntoEditor: { enabled: false },
        unicodeHighlight: { nonBasicASCII: false },
        unusualLineTerminators: 'off',
        ariaLabel: 'Markdown 源码',
        fontSize: 13,
        padding: { top: 16, bottom: 24 },
      });
      view.current = instance;
      registerSelection?.(() =>
        sourceSelection(
          instance,
          () =>
            disposed ||
            composing ||
            pastePending.current ||
            instance.getOption(editor.EditorOption.readOnly)
        )
      );
      setTheme.current = editor.setTheme;
      const onPaste = (event: ClipboardEvent) => {
        if (composing || event.defaultPrevented || instance.getRawOptions().readOnly) return;
        const handled = pasteImage(event, () => {
          const cursor = instance.getSelection()?.getEndPosition();
          if (!cursor) return null;
          const version = document.getVersionId();
          return {
            isCurrent: () =>
              !disposed &&
              !composing &&
              !instance.getRawOptions().readOnly &&
              document.getVersionId() === version,
            insert: (images) => {
              const markup = images.map(editorImageMarkdown);
              if (markup.some((item) => item === null)) return false;
              const range = {
                startLineNumber: cursor.lineNumber,
                endLineNumber: cursor.lineNumber,
                startColumn: cursor.column,
                endColumn: cursor.column,
              };
              instance.pushUndoStop();
              const inserted = instance.executeEdits('clipboard-image', [
                { range, text: markup.join('\n\n'), forceMoveMarkers: true },
              ]);
              instance.pushUndoStop();
              return inserted;
            },
          };
        });
        if (handled) event.stopPropagation();
      };
      container.addEventListener('paste', onPaste, true);
      subscriptions.push({ dispose: () => container.removeEventListener('paste', onPaste, true) });
      subscriptions.push(
        instance.onDidCompositionStart(() => {
          composing = true;
        }),
        instance.onDidCompositionEnd(() => {
          composing = false;
          queueMicrotask(() => {
            if (!disposed && !composing) reportEdit(source.text);
          });
        }),
        document.onDidChangeContent(({ changes }) => {
          source.update(document.getAlternativeVersionId(), changes);
          if (!composing) reportEdit(source.text);
        })
      );
      setStatus('ready');
    };

    void setup().catch((error: unknown) => {
      if (disposed) return;
      console.error('Unable to load Markdown source editor', error);
      setStatus('failed');
    });

    return () => {
      disposed = true;
      registerSelection?.(null);
      registerFlush(null);
      subscriptions.forEach((subscription) => subscription.dispose());
      view.current?.dispose();
      view.current = null;
      setTheme.current = null;
      model?.dispose();
    };
  }, [initial, registerFlush, registerSelection, pastePending]);

  useEffect(() => {
    setTheme.current?.(dark ? 'vs-dark' : 'vs');
    view.current?.updateOptions({ readOnly: !editable });
  }, [dark, editable]);

  return (
    <div className="orca-plain-mount" aria-busy={status === 'loading'}>
      {status === 'loading' && (
        <span role="status">{t('knowledge.loading', { defaultValue: 'Loading…' })}</span>
      )}
      {status === 'failed' && <span role="alert">{t('knowledge.editorNotReady')}</span>}
      <div className="orca-monaco-editor" aria-label="Markdown 源码" ref={mount} />
    </div>
  );
}
