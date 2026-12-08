import DOMPurify from 'dompurify';

let mermaidRenderSequence = 0;
let mermaidInitializedTheme: 'dark' | 'default' | null = null;
const mermaidCache = new Map<string, Promise<string>>();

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
  if (cached) return cached;

  const renderPromise = (async () => {
    const { default: mermaid } = await import('mermaid');
    if (mermaidInitializedTheme !== theme) {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme,
        // The sanitizer accepts SVG text, but drops HTML labels inside foreignObject.
        htmlLabels: false,
        secure: [...(mermaid.mermaidAPI.defaultConfig.secure ?? []), 'htmlLabels'],
      });
      mermaidInitializedTheme = theme;
    }
    const id = `orca-mermaid-${++mermaidRenderSequence}`;
    const { svg } = await mermaid.render(id, source);
    return String(
      DOMPurify.sanitize(svg, {
        USE_PROFILES: { svg: true, svgFilters: true },
      })
    );
  })();

  mermaidCache.set(cacheKey, renderPromise);
  renderPromise.catch(() => mermaidCache.delete(cacheKey));
  return renderPromise;
}
