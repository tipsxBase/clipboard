import type { TextManifest, Transform } from './text.ts';

export const manifest: TextManifest = {
  id: 'example.line-count',
  name: '行数统计',
  version: '1.0.0',
  apiVersion: 1,
  permissions: ['selectedText'],
};
export const transform: Transform = (text) =>
  String(text === '' ? 0 : text.split(/\r\n?|\n/).length);
