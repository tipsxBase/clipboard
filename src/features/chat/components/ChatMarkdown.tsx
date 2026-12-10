import { isTauri } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import katex from 'katex';
import { Maximize2 } from 'lucide-react';
import {
  Fragment,
  createElement,
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { parseChatSourceUrl } from '../chatSources';
import { ChatMarkdownCode } from './ChatMarkdownCode';
import { copyMarkdownSelection } from './chatMarkdownClipboard';
import { parseChatMarkdown, type GeneratedMarkdown } from './chatMarkdownParser';
import { isMathFence } from './vendor/opencode/markdown-math';
import { project, type Block } from './vendor/opencode/markdown-stream';
import {
  createPacedTextState,
  TEXT_RENDER_PACE_MS,
  transitionPacedText,
} from './vendor/opencode/paced-text-machine';
import 'katex/dist/katex.min.css';
import './chat-markdown.css';

type MarkdownRenderContext = ReturnType<typeof parseChatMarkdown> & {
  id: string;
  headings: Map<string, number>;
};

const parsedBlocks = new WeakMap<Block, ReturnType<typeof parseChatMarkdown>>();

function externalUrl(source: string, media = false) {
  if (
    !source ||
    [...source].some(
      (character) => character <= ' ' || character === '\\' || character === '\u007f'
    )
  )
    return;
  try {
    const url = new URL(source);
    const allowed = media ? ['https:', 'http:'] : ['https:', 'http:', 'mailto:', 'tel:'];
    if (allowed.includes(url.protocol) && !url.username && !url.password) return source;
  } catch {
    // Relative source paths and unsupported URL schemes remain text.
  }
}

function anchorName(text: string) {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
    .replace(/\s+/g, '-');
}

function fragmentName(href: string) {
  try {
    return anchorName(decodeURIComponent(href.slice(1)));
  } catch {
    return '';
  }
}

function MarkdownLink({
  href,
  title,
  fragment,
  children,
}: {
  href: string;
  title?: string;
  fragment: string;
  children: ReactNode;
}) {
  if (parseChatSourceUrl(href))
    return (
      <Link to={href} title={title}>
        {children}
      </Link>
    );
  if (fragment) {
    return (
      <a
        href={`#${fragment}`}
        title={title}
        onClick={(event) => {
          event.preventDefault();
          const target = document.getElementById(fragment);
          if (!target) return;
          target.focus({ preventScroll: true });
          target.scrollIntoView?.({ block: 'nearest' });
        }}
      >
        {children}
      </a>
    );
  }
  const address = externalUrl(href);
  if (!address) return <span>{children}</span>;
  const openExternal = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isTauri()) return;
    event.preventDefault();
    // Use the existing desktop opener scope for external links.
    void openUrl(address).catch((): undefined => undefined);
  };
  return (
    <a
      href={address}
      title={title}
      target="_blank"
      rel="noopener noreferrer"
      onClick={openExternal}
    >
      {children}
    </a>
  );
}

function MarkdownImage({
  src,
  alt,
  title,
  insideLink,
}: {
  src: string;
  alt: string;
  title?: string;
  insideLink: boolean;
}) {
  const { t } = useTranslation();
  const [failedSource, setFailedSource] = useState<string>();
  if (!src || failedSource === src) return <span>{alt}</span>;
  const preview = (
    <img
      src={src}
      alt={alt}
      title={title}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailedSource(src)}
    />
  );
  if (insideLink) return preview;
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          type="button"
          aria-label={alt || t('chat.openImage')}
          className="chat-markdown-image-trigger"
        >
          {preview}
          <Maximize2 aria-hidden="true" className="size-3" data-chat-markdown-control="" />
        </button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[90vh] max-w-[90vw] overflow-auto pt-10"
        aria-describedby={undefined}
      >
        <DialogTitle className="sr-only">{alt || t('chat.openImage')}</DialogTitle>
        <img
          className="m-auto max-h-[78vh] max-w-full object-contain"
          src={src}
          alt={alt}
          referrerPolicy="no-referrer"
        />
      </DialogContent>
    </Dialog>
  );
}

const MarkdownMath = memo(function MarkdownMath({
  source,
  display,
  fallback,
}: {
  source: string;
  display: boolean;
  fallback: ReactNode;
}) {
  try {
    const html = katex.renderToString(source, {
      displayMode: display,
      throwOnError: true,
      trust: false,
      maxSize: 10,
      maxExpand: 1000,
    });
    return (
      <span
        className="chat-markdown-math"
        data-chat-math-source={source}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  } catch {
    return <>{fallback}</>;
  }
});

function renderPart(part: GeneratedMarkdown, key: number) {
  switch (part.kind) {
    case 'math':
      return <MarkdownMath key={key} {...part} />;
    case 'code': {
      const code = <ChatMarkdownCode {...part} />;
      if (part.complete && isMathFence(part.language)) {
        return <MarkdownMath key={key} source={part.source} display fallback={code} />;
      }
      return <ChatMarkdownCode key={key} {...part} />;
    }
    case 'checkbox':
      return <input key={key} type="checkbox" checked={part.checked} disabled readOnly />;
  }
}

function renderDom(
  node: ChildNode,
  key: number,
  context: MarkdownRenderContext,
  insideLink = false
): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent;
  if (!(node instanceof Element)) return null;

  const index = node.getAttribute(context.decorationAttribute);
  if (index !== null && context.parts[Number(index)]) {
    return renderPart(context.parts[Number(index)], key);
  }

  const tag = node.localName;
  const get = (attribute: string) => node.getAttribute(attribute) ?? '';
  const title = get('title') || undefined;
  if (tag === 'img') {
    return (
      <MarkdownImage
        key={key}
        src={externalUrl(get('src'), true) ?? ''}
        alt={get('alt')}
        title={title}
        insideLink={insideLink}
      />
    );
  }
  if (tag === 'source') {
    const src = externalUrl(get('src'), true);
    return src && <source key={key} src={src} type={get('type') || undefined} />;
  }

  const children = Array.from(node.childNodes, (child, index) =>
    renderDom(child, index, context, insideLink || tag === 'a')
  );
  if (tag === 'a') {
    const href = get('href');
    const fragment = href.startsWith('#') && fragmentName(href);
    return (
      <MarkdownLink
        key={key}
        href={href}
        title={title}
        fragment={fragment ? `${context.id}-${fragment}` : ''}
      >
        {children}
      </MarkdownLink>
    );
  }
  if (tag === 'table')
    return (
      <div key={key} className="chat-markdown-table">
        <table>{children}</table>
      </div>
    );
  if (tag === 'audio' || tag === 'video') {
    return createElement(
      tag,
      {
        key,
        title,
        src: externalUrl(get('src'), true),
        controls: true,
        playsInline: true,
        preload: 'none',
        crossOrigin: 'anonymous',
      },
      children
    );
  }

  const attributes: Record<string, string | number | boolean> = { key };
  if (title) attributes.title = title;
  const heading = /^h[1-6]$/.test(tag);
  const slug = get('id') || (heading ? anchorName(node.textContent) : '');
  if (slug) {
    const target = anchorName(slug);
    const count = context.headings.get(target) ?? 0;
    context.headings.set(target, count + 1);
    attributes.id = `${context.id}-${target}${count ? `-${count}` : ''}`;
    attributes.tabIndex = -1;
  }
  if (tag === 'details' && node.hasAttribute('open')) attributes.open = true;
  if (tag === 'ol' && /^-?\d{1,10}$/.test(get('start'))) attributes.start = Number(get('start'));
  if (tag === 'th' || tag === 'td') {
    const align = get('align');
    if (['left', 'right', 'center'].includes(align)) attributes.align = align;
    for (const [attribute, prop] of [
      ['colspan', 'colSpan'],
      ['rowspan', 'rowSpan'],
    ]) {
      if (/^\d{1,2}$/.test(get(attribute))) attributes[prop] = Number(get(attribute));
    }
  }
  return createElement(tag, attributes, ...children);
}

function renderBlock(block: Block, id: string, headings: Map<string, number>) {
  if (block.mode === 'code') {
    return renderPart(
      {
        kind: 'code',
        source: block.src,
        language: block.language?.toLowerCase() ?? '',
        complete: block.complete === true,
      },
      0
    );
  }

  let parsed = parsedBlocks.get(block);
  if (!parsed) {
    parsed = parseChatMarkdown(block.src, block.mode === 'live');
    parsedBlocks.set(block, parsed);
  }
  const context = { ...parsed, id, headings };
  return Array.from(parsed.dom.childNodes, (node, index) => renderDom(node, index, context));
}

function usePacedMarkdownSource(source: string, streaming: boolean) {
  const [state, setState] = useState(() => createPacedTextState(source));
  const attempt = state.status === 'pacing' ? state.attempt : undefined;

  useLayoutEffect(() => {
    setState((current) =>
      transitionPacedText(current, { type: 'sync', text: source, live: streaming })
    );
  }, [source, streaming]);

  useEffect(() => {
    if (attempt === undefined) return;
    const timer = window.setTimeout(() => {
      setState((current) => transitionPacedText(current, { type: 'tick', attempt }));
    }, TEXT_RENDER_PACE_MS);
    return () => window.clearTimeout(timer);
  }, [attempt]);

  return streaming && state.status !== 'disposed' ? state.shown : source;
}

export const ChatMarkdown = memo(function ChatMarkdown({
  source,
  streaming,
}: {
  source: string;
  streaming: boolean;
}) {
  const id = useId();
  const pacedSource = usePacedMarkdownSource(source, streaming);
  const [view, setView] = useState(() => ({
    projection: project(undefined, pacedSource, streaming),
    streaming,
  }));

  useLayoutEffect(() => {
    if (view.projection.text === pacedSource && view.streaming === streaming) return;
    // OpenCode's incremental stream mutates its parser. Advance it only for committed props.
    const previous = view.streaming ? view.projection : undefined;
    setView({ projection: project(previous, pacedSource, streaming), streaming });
  }, [pacedSource, streaming, view]);

  const children = useMemo(() => {
    const { projection, streaming } = view;
    // Clipo footnotes share definitions and numbering across the entire message.
    const blocks: Block[] = /\[\^[^\]\s]+\]:/.test(projection.text)
      ? [{ raw: projection.text, src: projection.text, mode: streaming ? 'live' : 'full' }]
      : projection.blocks;
    const headings = new Map<string, number>();
    return blocks.map((block, index) => (
      <Fragment key={index}>{renderBlock(block, id, headings)}</Fragment>
    ));
  }, [id, view]);
  return (
    <div className="chat-markdown" data-chat-markdown="" onCopy={copyMarkdownSelection}>
      {children}
    </div>
  );
});
