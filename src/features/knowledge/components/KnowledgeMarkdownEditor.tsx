import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { JSONContent } from '@tiptap/core';
import { CodeXml, SquarePen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import type { KnowledgeItem } from '@/types';
import { createOrcaCodec } from '../source-editor/orca/createOrcaExtensions';
import { enterRichMode, type RichSession } from '../source-editor/orca/draftMode';
import type { RichSnapshotReader } from '../source-editor/orca/draftSnapshot';
import {
  readKnowledgeMarkdown,
  type BlockedKnowledgeSave,
  type KnowledgeMarkdownRead,
} from '../source-editor/orca/knowledgeSave';
import { OrcaRichDocument } from '../source-editor/orca/OrcaRichDocument';
import { OrcaSourceDocument } from '../source-editor/orca/OrcaSourceDocument';
import './knowledge-markdown-editor.css';

export interface KnowledgeMarkdownEditorHandle {
  readForSave: () => string | null;
  confirmSaved: (markdown: string) => void;
}

interface Props {
  initialMarkdown: string;
  editable: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onNavigateToItem?: (item: KnowledgeItem) => void;
  ref: Ref<KnowledgeMarkdownEditorHandle>;
}

type PaneContent = { mode: 'rich'; document: JSONContent } | { mode: 'source'; markdown: string };
type Pane = PaneContent & { revision: number };

export function KnowledgeMarkdownEditor({
  initialMarkdown,
  editable,
  onDirtyChange,
  onNavigateToItem,
  ref,
}: Props) {
  const { t } = useTranslation();
  const [codec] = useState(createOrcaCodec);
  const [initial] = useState(() => enterRichMode(initialMarkdown, codec));
  const session = useRef<RichSession | null>(initial.mode === 'rich' ? initial : null);
  const loadedRichSource = useRef(initial.mode === 'rich' ? initial.original : null);
  const richGetter = useRef<RichSnapshotReader | null>(null);
  const sourceGetter = useRef<(() => string | null) | null>(null);
  const saved = useRef(initialMarkdown);
  const lookup = useRef(0);
  const [pane, setPane] = useState<Pane>(
    initial.mode === 'rich'
      ? { mode: 'rich', document: initial.document, revision: 0 }
      : { mode: 'source', markdown: initialMarkdown, revision: 0 }
  );
  const [notice, setNotice] = useState(initial.mode === 'source' ? initial.reason : undefined);
  const [blocked, setBlocked] = useState<BlockedKnowledgeSave | null>(null);
  const [candidate, setCandidate] = useState<string | null>(null);

  const registerRich = useCallback((getter: RichSnapshotReader | null) => {
    richGetter.current = getter;
  }, []);
  const registerSource = useCallback((getter: (() => string | null) | null) => {
    sourceGetter.current = getter;
  }, []);

  const readDraft = useCallback((): KnowledgeMarkdownRead => {
    if (session.current) {
      const current = session.current;
      const baseline =
        current.original === loadedRichSource.current ? current.canonical : undefined;
      return readKnowledgeMarkdown(codec, current, richGetter.current?.(baseline) ?? null);
    }
    const markdown = sourceGetter.current?.();
    return markdown != null ? { markdown } : { unavailable: true };
  }, [codec]);

  const refreshDirty = useCallback(() => {
    const result = readDraft();
    if ('markdown' in result) {
      setBlocked(null);
      onDirtyChange(result.markdown !== saved.current);
    } else if ('blocked' in result) {
      setBlocked(result.blocked);
      onDirtyChange(true);
    }
  }, [onDirtyChange, readDraft]);

  const onRichChange = useCallback(() => {
    setBlocked(null);
    onDirtyChange(true);
  }, [onDirtyChange]);
  const onSourceEdit = useCallback(
    (markdown: string) => {
      if (!session.current) onDirtyChange(markdown !== saved.current);
    },
    [onDirtyChange]
  );

  const readChecked = () => {
    const result = readDraft();
    if ('markdown' in result) {
      setBlocked(null);
      onDirtyChange(result.markdown !== saved.current);
      return result.markdown;
    }
    if ('blocked' in result) setBlocked(result.blocked);
    else setNotice(t('knowledge.editorNotReady'));
    return null;
  };

  useImperativeHandle(ref, () => ({
    readForSave() {
      if (candidate !== null) {
        setNotice(t('knowledge.editorResolveCandidate'));
        return null;
      }
      return readChecked();
    },
    confirmSaved(markdown) {
      saved.current = markdown;
      // Rebase to the bytes acknowledged by the backend, not a newer in-flight edit.
      if (session.current) {
        const result = enterRichMode(markdown, codec);
        if (result.mode === 'rich') session.current = result;
      }
      setNotice(undefined);
      refreshDirty();
    },
  }));

  const open = (next: PaneContent) => {
    setNotice(undefined);
    setBlocked(null);
    setPane((old) => ({ ...next, revision: old.revision + 1 }));
  };

  const switchMode = (mode: Pane['mode']) => {
    if (pane.mode === mode || candidate !== null) return;
    const markdown = readChecked();
    if (markdown === null) return;
    if (mode === 'rich') {
      const result = enterRichMode(markdown, codec);
      if (result.mode === 'source') {
        setNotice(result.reason);
        return;
      }
      session.current = result;
      loadedRichSource.current = result.original;
      open({ mode: 'rich', document: result.document });
    } else {
      session.current = null;
      open({ mode: 'source', markdown });
    }
  };

  const inspectCandidate = () => {
    const result = readDraft();
    if ('blocked' in result) setCandidate(result.blocked.candidate);
    else refreshDirty();
  };

  const adoptCandidate = () => {
    const markdown = sourceGetter.current?.();
    if (markdown == null) return;
    session.current = null;
    setCandidate(null);
    open({ mode: 'source', markdown });
    onDirtyChange(markdown !== saved.current);
  };

  useEffect(
    () => () => {
      lookup.current += 1;
    },
    []
  );
  const openWikiLink = useCallback(
    async (target: string) => {
      if (!onNavigateToItem) return;
      const request = ++lookup.current;
      try {
        const items = await invoke<KnowledgeItem[]>('list_knowledge_items', {
          query: target,
        });
        if (request !== lookup.current) return;
        const matches = items.filter(
          (item) => item.status === 'active' && item.title.trim() === target.trim()
        );
        if (matches.length === 1) onNavigateToItem(matches[0]);
        else
          setNotice(
            t(matches.length ? 'knowledge.wikiLinkAmbiguous' : 'knowledge.wikiLinkMissing')
          );
      } catch {
        if (request === lookup.current) setNotice(t('knowledge.wikiLinkFailed'));
      }
    },
    [onNavigateToItem, t]
  );

  const sourceMarkdown = candidate ?? (pane.mode === 'source' ? pane.markdown : null);
  const richVisible = pane.mode === 'rich' && candidate === null;
  const richModeLabel = t('knowledge.modeRich');
  const sourceModeLabel = t('knowledge.modeRaw');
  const modeControls = (
    <div className="knowledge-markdown-mode" role="group" aria-label={t('knowledge.editorMode')}>
      <Button
        type="button"
        size="icon-sm"
        variant={richVisible ? 'secondary' : 'ghost'}
        aria-label={richModeLabel}
        title={richModeLabel}
        aria-pressed={richVisible}
        disabled={candidate !== null}
        onClick={() => switchMode('rich')}
      >
        <SquarePen aria-hidden="true" />
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant={richVisible ? 'ghost' : 'secondary'}
        aria-label={sourceModeLabel}
        title={sourceModeLabel}
        aria-pressed={!richVisible}
        disabled={candidate !== null}
        onClick={() => switchMode('source')}
      >
        <CodeXml aria-hidden="true" />
      </Button>
    </div>
  );
  return (
    <section className="knowledge-markdown-editor" aria-label={t('knowledge.editorBody')}>
      {!richVisible && modeControls}
      {notice && (
        <p className="orca-editor-notice" role="status">
          {notice}
        </p>
      )}
      {blocked && candidate === null && (
        <div className="orca-editor-notice">
          <p role="status">
            {blocked.reason} {t('knowledge.editorOriginalKept')}
          </p>
          <Button size="sm" variant="outline" onClick={inspectCandidate}>
            {t('knowledge.editorInspectCandidate')}
          </Button>
        </div>
      )}
      {candidate !== null && (
        <div className="orca-editor-notice">
          <p>{t('knowledge.editorCandidateUnsaved')}</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setCandidate(null);
              setNotice(undefined);
            }}
          >
            {t('knowledge.editorBackToRich')}
          </Button>
          <Button size="sm" variant="ghost" onClick={adoptCandidate}>
            {t('knowledge.editorAdoptCandidate')}
          </Button>
        </div>
      )}
      {pane.mode === 'rich' && (
        <div className="knowledge-markdown-rich-pane" hidden={candidate !== null}>
          <OrcaRichDocument
            key={pane.revision}
            initialDocument={pane.document}
            codec={codec}
            editable={editable}
            modeControls={richVisible ? modeControls : undefined}
            onChange={onRichChange}
            onPasteNotice={setNotice}
            onOpenWikiLink={openWikiLink}
            registerFlush={registerRich}
          />
        </div>
      )}
      {sourceMarkdown !== null && (
        <div className="knowledge-markdown-scroll">
          <OrcaSourceDocument
            key={candidate !== null ? 'candidate' : pane.revision}
            initialMarkdown={sourceMarkdown}
            editable={editable}
            onEdit={onSourceEdit}
            onPasteNotice={setNotice}
            registerFlush={registerSource}
          />
        </div>
      )}
    </section>
  );
}
