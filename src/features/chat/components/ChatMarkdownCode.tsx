import { Maximize2, WrapText } from 'lucide-react';
import { Fragment, memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Token } from 'monaco-editor';
import { Dialog, DialogTrigger } from '@/components/ui/dialog';
import { renderMermaidSource } from '@/features/knowledge/source-editor/markdownMedia';
import { ChatCopyAction, chatMessageActionClass } from './ChatCopyAction';
import { ChatDiagramPreview, type ChatDiagramImage } from './ChatDiagramPreview';

function HighlightedCode({ source, language }: { source: string; language: string }) {
  const [result, setResult] = useState<{ source: string; language: string; lines: Token[][] }>();
  const lines =
    result && result.language === language && source.startsWith(result.source)
      ? result.lines
      : undefined;

  useEffect(() => {
    if (!language || ['text', 'plaintext', 'math', 'latex', 'mermaid'].includes(language)) return;
    if (source.length > 100_000) return;
    let active = true;
    void import('./chatCodeHighlight')
      .then(({ highlightChatCode }) => (active ? highlightChatCode(source, language) : undefined))
      .then((lines) => {
        if (active && lines) setResult({ source, language, lines });
      })
      .catch((): undefined => undefined);
    return () => {
      active = false;
    };
  }, [language, source]);

  if (!lines) return source;
  return source.split('\n').map((line, lineIndex) => (
    <Fragment key={lineIndex}>
      {lineIndex > 0 && '\n'}
      {lines[lineIndex]?.length
        ? lines[lineIndex].map((token, index, tokens) => (
            <span key={token.offset} data-syntax={token.type.split('.')[0] || undefined}>
              {line.slice(token.offset, tokens[index + 1]?.offset)}
            </span>
          ))
        : line}
    </Fragment>
  ));
}

function MarkdownDiagram({ diagram }: { diagram: ChatDiagramImage }) {
  const { t } = useTranslation();
  const image = (
    <img src={diagram.url} alt={t('chat.diagram')} width={diagram.width} height={diagram.height} />
  );
  return (
    <Dialog>
      <div className="chat-markdown-diagram">
        {image}
        <DialogTrigger asChild>
          <button
            type="button"
            className={chatMessageActionClass}
            aria-label={t('chat.openDiagram')}
            title={t('chat.openDiagram')}
            data-chat-markdown-control=""
          >
            <Maximize2 className="size-3" aria-hidden="true" />
          </button>
        </DialogTrigger>
      </div>
      <ChatDiagramPreview image={diagram} />
    </Dialog>
  );
}

function useMermaid(source: string | undefined) {
  const [diagram, setDiagram] = useState<{
    source: string;
    theme: boolean;
    image: ChatDiagramImage;
  }>();
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  useEffect(() => {
    if (!source) return;
    const html = document.documentElement;
    const observer = new MutationObserver(() => setDark(html.classList.contains('dark')));
    observer.observe(html, { attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, [source]);

  useEffect(() => {
    if (!source) return;
    let active = true;
    // The browser treats the sanitized SVG as an image, so diagram scripts, links and resources
    // are inert. Asynchronous completion cannot reattach markup after a message changes.
    void renderMermaidSource(source, dark)
      .then((svg) => {
        if (!active) return;
        const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
        const box =
          root
            .getAttribute('viewBox')
            ?.trim()
            .split(/[\s,]+/)
            .map(Number) ?? [];
        const dimensions = box
          .slice(2)
          .map((value) => (Number.isFinite(value) && value > 0 ? value : undefined));
        setDiagram({
          source,
          theme: dark,
          image: {
            url: `data:image/svg+xml,${encodeURIComponent(svg)}`,
            width: dimensions[0] ?? 300,
            height: dimensions[1] ?? 150,
          },
        });
      })
      .catch((): undefined => undefined);
    return () => {
      active = false;
    };
  }, [source, dark]);
  return diagram && diagram.source === source && diagram.theme === dark ? diagram.image : undefined;
}

export const ChatMarkdownCode = memo(function ChatMarkdownCode({
  source,
  language,
  complete,
}: {
  source: string;
  language: string;
  complete: boolean;
}) {
  const { t } = useTranslation();
  const [wrap, setWrap] = useState(false);
  const wrapLabel = t(wrap ? 'chat.unwrapCode' : 'chat.wrapCode');
  const diagram = useMermaid(complete && language === 'mermaid' ? source : undefined);

  return (
    <div className="chat-markdown-code" data-code-wrap={wrap} data-code-complete={complete}>
      <div className="chat-markdown-code-actions" data-chat-markdown-control="">
        <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{language}</span>
        <div className="flex shrink-0 items-center gap-1">
          {!diagram && (
            <button
              type="button"
              aria-label={wrapLabel}
              title={wrapLabel}
              aria-pressed={wrap}
              className={chatMessageActionClass}
              onClick={() => setWrap((value) => !value)}
            >
              <WrapText className="size-3" aria-hidden="true" />
            </button>
          )}
          {source && <ChatCopyAction text={source} code />}
        </div>
      </div>
      {diagram ? (
        <MarkdownDiagram diagram={diagram} />
      ) : (
        <pre>
          <code className={language ? `language-${language}` : undefined}>
            <HighlightedCode source={source} language={language} />
          </code>
        </pre>
      )}
    </div>
  );
});
