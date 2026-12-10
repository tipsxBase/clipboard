// @vitest-environment jsdom
import { afterAll, beforeAll, expect, it } from 'vitest';
import { renderMermaidSource } from './markdownMedia';

// Mermaid requires SVG layout APIs that jsdom does not implement. Only
// geometry is stubbed; Mermaid and the sanitizer both run normally.
beforeAll(() => {
  Object.defineProperties(SVGElement.prototype, {
    getBBox: { configurable: true, value: () => ({ x: 0, y: 0, width: 120, height: 24 }) },
    getComputedTextLength: { configurable: true, value: () => 80 },
  });
});

afterAll(() => {
  Reflect.deleteProperty(SVGElement.prototype, 'getBBox');
  Reflect.deleteProperty(SVGElement.prototype, 'getComputedTextLength');
});

it.each([
  { name: 'light theme', frontmatter: '', dark: false },
  {
    name: 'dark theme with an HTML-label preference',
    frontmatter: '---\nconfig:\n  htmlLabels: true\n---\n',
    dark: true,
  },
])('keeps node and edge labels in the sanitized SVG ($name)', async ({ frontmatter, dark }) => {
  const svg = await renderMermaidSource(
    frontmatter + 'flowchart LR\n  A[开始] -->|请求| B[结束]',
    dark
  );
  const fragment = document.createElement('template');
  fragment.innerHTML = svg;
  const diagram = fragment.content.querySelector('svg');
  const labels = [...(diagram?.querySelectorAll('text') ?? [])].map((node) => node.textContent);

  expect(diagram?.querySelector('rect')).not.toBeNull();
  expect(labels).toEqual(expect.arrayContaining(['开始', '请求', '结束']));
  expect(diagram?.querySelector('foreignObject')).toBeNull();
});

it('cleans staged browser markup when Mermaid rejects a diagram', async () => {
  const before = Array.from(document.body.children);
  await expect(renderMermaidSource('this is not a supported diagram', false)).rejects.toThrow();
  expect(Array.from(document.body.children)).toEqual(before);
});
