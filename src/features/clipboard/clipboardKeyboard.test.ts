// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { isClipboardHistoryShortcut } from './clipboardKeyboard';

function keyFrom(tag: string, key: string) {
  const control = document.createElement(tag);
  if (tag === 'a') control.setAttribute('href', '/knowledge');
  let handled: boolean;
  control.addEventListener('keydown', (event) => (handled = isClipboardHistoryShortcut(event)));
  control.dispatchEvent(new KeyboardEvent('keydown', { key }));
  return handled;
}

it('keeps Enter and Space available for the workspace rail and sidebar controls', () => {
  expect(keyFrom('a', 'Enter')).toBe(false);
  expect(keyFrom('button', ' ')).toBe(false);
  expect(keyFrom('input', 'ArrowDown')).toBe(false);
  expect(keyFrom('div', 'Enter')).toBe(true);
  expect(keyFrom('div', ' ')).toBe(true);
});
