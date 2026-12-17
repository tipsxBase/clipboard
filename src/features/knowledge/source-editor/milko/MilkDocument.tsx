import { invoke, isTauri } from '@tauri-apps/api/core';
import { bindEditorLinks } from '../editorLinks';
import { isMac } from '@/lib/is';
import { MilkDialog } from './MilkDialog';
import { useLayoutEffect, useRef, useState } from 'react';
import { useDarkMode } from '@/hooks/useDarkMode';
import type { MilkFrame, MilkSession } from './frame';
import type { Preferences } from './preferences';

interface Props {
  markdown: string;
  editable: boolean;
  preferences: React.RefObject<Preferences | undefined>;
  register: (session: MilkSession | null) => void;
  pending: () => void;
  onLinkError: (message: string) => void;
  save?: () => void;
  change: (markdown: string) => void;
  recover: (markdown: string, reason: string) => void;
  failed: (markdown: string) => void;
}

// Keyboard events in the same-origin frame never bubble to the main document.
// Leave the native menu alone for search fields, dialogs and the rest of Clipo.
function bindEditorKeys(page: Window) {
  if (!isMac() || !isTauri()) return;
  const doc = page.document;
  let routed = false;
  const route = (active: boolean) => {
    if (active === routed) return;
    routed = active;
    void invoke('markdown_editor_focus', { active }).catch(console.error);
  };
  const focus = () => route(!!doc.activeElement?.matches('.ProseMirror, .cm-content'));
  const blur = () => route(false);
  doc.addEventListener('focusin', focus);
  doc.addEventListener('focusout', blur);
  page.addEventListener('focus', focus);
  page.addEventListener('blur', blur);
  focus();
  return () => {
    doc.removeEventListener('focusin', focus);
    doc.removeEventListener('focusout', blur);
    page.removeEventListener('focus', focus);
    page.removeEventListener('blur', blur);
    blur();
  };
}

// The same-origin page only loads the bundled MilkO entry. Never send note text via URL or broadcast.
export function MilkDocument(props: Props) {
  const dark = useDarkMode();
  const [dialog, setDialog] = useState<{
    kind: 'options' | 'shortcuts';
    initial: Preferences;
  } | null>(null);
  const draft = useRef(props.markdown);
  const current = useRef<MilkSession | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const unbindFrame = useRef<(() => void) | undefined>(undefined);
  const generation = useRef(0);
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  useLayoutEffect(() => {
    current.current?.theme(dark);
  }, [dark]);
  useLayoutEffect(() => {
    current.current?.setReadOnly(!props.editable);
  }, [props.editable]);
  useLayoutEffect(
    () => () => {
      generation.current++;
      unbindFrame.current?.();
      latest.current.register(null);
      current.current?.dispose();
      current.current = null;
    },
    []
  );
  async function load() {
    unbindFrame.current?.();
    setDialog(null);
    // A frame reload must not revert to the content from the last mode switch.
    latest.current.register(null);
    current.current = null;
    const id = ++generation.current;
    const live = () => id === generation.current;
    const page = frame.current?.contentWindow as MilkFrame | null;
    try {
      if (!page?.openMilk) throw new Error('MilkO not loaded');
      const session = await page.openMilk({
        markdown: draft.current,
        readonly: !props.editable,
        dark,
        preferences: props.preferences.current,
        showDialog(kind, initial) {
          if (live()) setDialog({ kind, initial });
        },
        change(value) {
          if (live()) {
            draft.current = value;
            latest.current.change(value);
          }
        },
        pending() {
          if (live()) latest.current.pending();
        },
        recover(value, reason) {
          if (live()) latest.current.recover(value, reason);
        },
        save() {
          if (live()) latest.current.save?.();
        },
      });
      if (!live()) {
        session.dispose();
        return;
      }
      current.current = session;
      if (latest.current.editable !== props.editable) session.setReadOnly(!latest.current.editable);
      session.theme(document.documentElement.classList.contains('dark'));
      const unbindKeys = bindEditorKeys(page);
      const unbindLinks = bindEditorLinks(
        page.document,
        frame.current!.parentElement!,
        () => latest.current.editable,
        (message) => {
          if (live()) latest.current.onLinkError(message);
        }
      );
      unbindFrame.current = () => {
        unbindKeys?.();
        unbindLinks();
      };
      latest.current.register(session);
    } catch {
      if (live()) latest.current.failed(draft.current);
    }
  }
  return (
    <>
      <iframe
        ref={frame}
        title="MilkO Markdown"
        className="w-full min-h-0 flex-1 border-0"
        src="./milko.html"
        onLoad={() => void load()}
      />
      {dialog && (
        <MilkDialog
          {...dialog}
          close={() => setDialog(null)}
          change={(next) => {
            if (!current.current) return;
            current.current.configure(next);
            props.preferences.current = next;
          }}
        />
      )}
    </>
  );
}
