import { applyEditorTheme, type EditorTheme, type MermaidTheme } from './themes';

export interface Preferences {
  appearance: 'auto' | 'light' | 'dark';
  editorTheme: EditorTheme;
  mermaidTheme: MermaidTheme;
  fontSize: number;
  wide: boolean;
}

export const DEFAULT_PREFERENCES: Preferences = {
  appearance: 'auto',
  editorTheme: 'clipo',
  mermaidTheme: 'auto',
  fontSize: 16,
  wide: false,
};

export function applyAppearance(preferences: Preferences): 'light' | 'dark' {
  const root = document.documentElement;
  root.dataset.milkoAppearance = preferences.appearance;
  root.style.setProperty('--milko-font-size', `${preferences.fontSize}px`);
  root.style.setProperty('--milko-editor-width', preferences.wide ? '1200px' : '960px');
  const theme =
    preferences.appearance === 'auto'
      ? root.classList.contains('dark')
        ? 'dark'
        : 'light'
      : preferences.appearance;
  root.style.colorScheme = theme;
  applyEditorTheme(preferences.editorTheme, theme);
  return theme;
}
