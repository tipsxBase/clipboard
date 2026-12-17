import classic from '@milkdown/crepe/theme/classic.css?raw';
import classicDark from '@milkdown/crepe/theme/classic-dark.css?raw';
import frame from '@milkdown/crepe/theme/frame.css?raw';
import frameDark from '@milkdown/crepe/theme/frame-dark.css?raw';
import nord from '@milkdown/crepe/theme/nord.css?raw';
import nordDark from '@milkdown/crepe/theme/nord-dark.css?raw';

import type { EditorTheme, MermaidTheme, ResolvedMermaidTheme } from './themeChoices';
export type { EditorTheme, MermaidTheme, ResolvedMermaidTheme } from './themeChoices';

const palettes = {
  clipo: { light: frame, dark: frameDark },
  classic: { light: classic, dark: classicDark },
  frame: { light: frame, dark: frameDark },
  nord: { light: nord, dark: nordDark },
};

/** Use Crepe's shipped palettes directly. They contain no remote imports or fonts. */
export function applyEditorTheme(theme: EditorTheme, appearance: 'light' | 'dark'): void {
  const root = document.documentElement;
  root.dataset.milkoEditorTheme = theme;
  root.dataset.milkoColorScheme = appearance;
  let style = document.getElementById('milko-editor-theme');
  if (!style) {
    style = document.createElement('style');
    style.id = 'milko-editor-theme';
    document.head.append(style);
  }
  const css = palettes[theme][appearance];
  if (style.textContent !== css) style.textContent = css;
}

export function resolveMermaidTheme(
  theme: MermaidTheme,
  appearance: 'light' | 'dark'
): ResolvedMermaidTheme {
  return theme === 'auto' ? (appearance === 'dark' ? 'dark' : 'default') : theme;
}
