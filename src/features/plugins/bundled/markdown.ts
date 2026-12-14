import type { TextPlugin } from '../textCommands';

const wrapCodeBlock = (text: string) => '```\n' + text + '\n```';

export const markdown: TextPlugin = {
  id: 'clipo.markdown',
  commands: [
    {
      id: 'text.wrapCodeBlock',
      slot: 'text',
      labelKey: 'quickActions.wrapCodeBlock',
      icon: 'Code',
      transform: wrapCodeBlock,
    },
    {
      id: 'code.wrapCodeBlock',
      slot: 'code',
      labelKey: 'quickActions.wrapCodeBlock',
      icon: 'Code',
      transform: wrapCodeBlock,
    },
    {
      id: 'url.copyMarkdownLink',
      slot: 'url',
      labelKey: 'quickActions.copyAsMarkdownLink',
      icon: 'Link',
      transform: (text) => `[${text}](${text})`,
    },
  ],
};
