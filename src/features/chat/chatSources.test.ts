import { expect, it } from 'vitest';
import { encodeChatSources, parseChatSourceUrl, splitChatSources } from './chatSources';

it('keeps source references with the prompt and accepts only exact internal record URLs', () => {
  const refs = [
    { kind: 'clipboard' as const, id: 27 },
    { kind: 'knowledge' as const, id: 81 },
  ];
  const encoded = encodeChatSources('核对地址', refs);
  expect(splitChatSources(encoded)).toEqual({ text: '核对地址', sources: refs });
  expect(parseChatSourceUrl('/knowledge?source=81')).toEqual(refs[1]);
  for (const url of [
    '//other.invalid/?clipboard=27',
    '/?clipboard=0',
    '/knowledge?source=81&other=1',
    '/?clipboard=999999999999999999999',
  ]) {
    expect(parseChatSourceUrl(url)).toBeNull();
  }
});
