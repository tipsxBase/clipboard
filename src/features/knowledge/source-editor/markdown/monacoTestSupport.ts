import { vi } from 'vitest';

export function stubMonacoBrowserApis() {
  // jsdom has no native editing commands or media query engine.
  Object.defineProperty(document, 'queryCommandSupported', {
    value: () => false,
    configurable: true,
  });
  // jsdom advertises WebKit without implementing its asynchronous clipboard APIs.
  Object.defineProperty(navigator, 'userAgent', {
    value: 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36',
    configurable: true,
  });
  Object.defineProperties(Range.prototype, {
    getClientRects: { value: (): DOMRect[] => [], configurable: true },
    getBoundingClientRect: { value: () => new DOMRect(), configurable: true },
  });
  vi.stubGlobal('CSS', { escape: (value: string) => value, supports: () => false });
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
}
