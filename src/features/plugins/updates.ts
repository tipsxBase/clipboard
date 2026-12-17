import { compareVersions } from '../../../plugin-sdk/catalog';
import { useLocalPlugins } from './localStore';
import { pluginStores } from './pluginStore';

// Both the rail and the page use the same snapshot. Reading it never starts a fetch.
export function usePluginUpdates() {
  const market = useLocalPlugins((s) => s.market);
  const entries = useLocalPlugins((s) => s.entries);
  const canvas = pluginStores.canvas();
  const drawio = pluginStores.drawio();
  const updates = new Set<string>();
  if (!market.online) return updates;

  for (const row of market.views) {
    const state = row.id === 'clipo.canvas' ? canvas : drawio;
    if (
      (state.status === 'enabled' || state.status === 'disabled') &&
      state.version &&
      compareVersions(row.version, state.version) > 0
    )
      updates.add(row.id);
  }
  for (const row of market.rows) {
    const installed = entries.find((entry) => entry.id === row.id);
    if (
      installed?.digest &&
      !installed.contributes &&
      compareVersions(row.version, installed.version) > 0
    )
      updates.add(row.id);
  }
  return updates;
}
