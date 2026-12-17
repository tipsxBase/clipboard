export const EDITOR_THEMES = [
  ['clipo', 'Clipo'],
  ['classic', 'Classic'],
  ['frame', 'Frame'],
  ['nord', 'Nord'],
] as const;
export type EditorTheme = (typeof EDITOR_THEMES)[number][0];

export const MERMAID_THEMES = [
  ['auto', '跟随外观'],
  ['default', 'Default'],
  ['dark', 'Dark'],
  ['forest', 'Forest'],
  ['neutral', 'Neutral'],
  ['base', 'Base'],
  ['neo', 'Neo'],
  ['neo-dark', 'Neo Dark'],
  ['redux', 'Redux'],
  ['redux-dark', 'Redux Dark'],
  ['redux-color', 'Redux Colour'],
  ['redux-dark-color', 'Redux Dark Colour'],
] as const;
export type MermaidTheme = (typeof MERMAID_THEMES)[number][0];
export type ResolvedMermaidTheme = Exclude<MermaidTheme, 'auto'>;
