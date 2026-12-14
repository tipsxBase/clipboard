import type { TextPlugin } from '../textCommands';

export const letterCase: TextPlugin = {
  id: 'clipo.letter-case',
  commands: [
    {
      id: 'text.copyUpper',
      slot: 'text',
      labelKey: 'quickActions.copyUppercase',
      icon: 'ArrowBigUp',
      transform: (text) => text.toUpperCase(),
    },
    {
      id: 'text.copyLower',
      slot: 'text',
      labelKey: 'quickActions.copyLowercase',
      icon: 'ArrowBigDown',
      transform: (text) => text.toLowerCase(),
    },
  ],
};
