import type { TextTransform } from './textApi';

// Only trusted, statically imported application modules may use this adapter.
export interface TextCommand {
  id: string;
  labelKey: string;
  icon: string;
  slot: 'text' | 'url' | 'code';
  transform: TextTransform;
}

export interface TextPlugin {
  id: string;
  commands: readonly TextCommand[];
}

export function createTextRegistry(plugins: readonly TextPlugin[]) {
  const ids = new Set<string>();
  const commands = new Map<string, TextCommand>();
  for (const plugin of plugins) {
    if (ids.has(plugin.id)) throw new Error(`Duplicate plugin: ${plugin.id}`);
    ids.add(plugin.id);
    for (const command of plugin.commands) {
      if (commands.has(command.id)) throw new Error(`Duplicate command: ${command.id}`);
      commands.set(command.id, command);
    }
  }

  return (slot: TextCommand['slot']) =>
    Array.from(commands.values()).filter((command) => command.slot === slot);
}
