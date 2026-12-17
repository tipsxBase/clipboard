export const groups = [
  [
    'Writing',
    [
      ['Save', ['Mod', 'S']],
      ['Undo', ['Mod', 'Z']],
      ['Redo', ['Mod', 'Shift', 'Z']],
      ['Line break', ['Shift', 'Enter']],
    ],
  ],
  [
    'Find and navigate',
    [
      ['Find and replace', ['Mod', 'F']],
      ['Toggle outline', ['Mod', 'Shift', 'O']],
      ['Next match in Find', ['Enter']],
      ['Previous match in Find', ['Shift', 'Enter']],
    ],
  ],
  [
    'Formatting',
    [
      ['Bold', ['Mod', 'B']],
      ['Italic', ['Mod', 'I']],
      ['Inline code', ['Mod', 'E']],
      ['Strikethrough', ['Mod', 'Alt', 'X']],
      ['Blockquote', ['Mod', 'Shift', 'B']],
    ],
  ],
  [
    'Blocks and lists',
    [
      ['Heading 1–6', ['Mod', 'Alt', '1–6']],
      ['Paragraph', ['Mod', 'Alt', '0']],
      ['Code block', ['Mod', 'Alt', 'C']],
      ['Bullet list', ['Mod', 'Alt', '8']],
      ['Numbered list', ['Mod', 'Alt', '7']],
      ['Indent list item', ['Tab']],
      ['Outdent list item', ['Shift', 'Tab']],
      ['Leave code block', ['Mod', 'Enter']],
    ],
  ],
] as const;

/** Reference for the installed Crepe keymaps and MilkO's existing navigation controls. */
export function shortcutLabel(platform = navigator.platform) {
  const mac = /Mac|iPhone|iPad/i.test(platform);
  return (key: string) =>
    key === 'Mod' ? (mac ? '⌘' : 'Ctrl') : key === 'Alt' && mac ? 'Option' : key;
}
