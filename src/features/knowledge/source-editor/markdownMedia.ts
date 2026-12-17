import DOMPurify from 'dompurify';

let mermaidRenderSequence = 0;
let mermaidInitializedTheme: 'dark' | 'default' | null = null;
const mermaidCache = new Map<string, Promise<string>>();
const mermaidCacheLimit = 64;
let mermaidRenderQueue = Promise.resolve();

export function resolveImageSource(source: string): string | null {
  try {
    if (source.startsWith('data:') && !source.toLowerCase().startsWith('data:image/')) return null;
    const url = new URL(source, window.location.href);
    if (!['http:', 'https:', 'data:', 'blob:', 'asset:', 'tauri:'].includes(url.protocol)) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

export async function renderMermaidSource(source: string, dark: boolean): Promise<string> {
  const theme = dark ? 'dark' : 'default';
  const cacheKey = `${theme}\u0000${source}`;
  const cached = mermaidCache.get(cacheKey);
  if (cached) {
    mermaidCache.delete(cacheKey);
    mermaidCache.set(cacheKey, cached);
    return cached;
  }

  // Mermaid uses shared configuration during asynchronous layout.
  const renderPromise = mermaidRenderQueue.then(async () => {
    const { default: mermaid } = await import('mermaid');
    if (mermaidInitializedTheme !== theme) {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme,
        // The sanitizer accepts SVG text, but drops HTML labels inside foreignObject.
        htmlLabels: false,
        suppressErrorRendering: true,
        secure: [
          ...(mermaid.mermaidAPI.defaultConfig.secure ?? []),
          'htmlLabels',
          'suppressErrorRendering',
        ],
      });
      mermaidInitializedTheme = theme;
    }
    const id = `clipo-mermaid-${++mermaidRenderSequence}`;
    const staging = document.createElement('div');
    staging.setAttribute('aria-hidden', 'true');
    staging.style.cssText =
      'position:fixed; inset:auto auto 0 -10000px; visibility:hidden; pointer-events:none';
    document.body.append(staging);
    try {
      const { svg } = await mermaid.render(id, source, staging);
      return String(
        DOMPurify.sanitize(svg, {
          USE_PROFILES: { svg: true, svgFilters: true },
        })
      );
    } finally {
      staging.remove();
    }
  });

  mermaidRenderQueue = renderPromise.then(
    (): void => {},
    (): void => {}
  );
  mermaidCache.set(cacheKey, renderPromise);
  if (mermaidCache.size > mermaidCacheLimit) mermaidCache.delete(mermaidCache.keys().next().value);
  renderPromise.catch(() => {
    if (mermaidCache.get(cacheKey) === renderPromise) mermaidCache.delete(cacheKey);
  });
  return renderPromise;
}
