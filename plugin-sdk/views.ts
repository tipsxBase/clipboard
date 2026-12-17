// Drawing identities never pass through the community text manifest parser.
export const viewDistribution =
  'https://raw.githubusercontent.com/tipsxBase/clipo-plugins/view-packages/';

const permissions = ['workspace.view', 'storage.private', 'editor.drawing'] as const;
export const officialViews = [
  {
    id: 'clipo.canvas',
    name: 'Excalidraw',
    version: '1.4.1',
    apiVersion: 1,
    permissions,
    sha256: '1b4b4596c67b79a29c0c0e661afe4ebf3346a65ca2b8857a6b93b7a1374fc3e7',
    url: 'clipo.canvas-1.4.1.clipoview',
    publisher: 'clipo',
  },
  {
    id: 'clipo.drawio',
    name: 'Draw.io',
    version: '1.1.1',
    apiVersion: 1,
    permissions,
    sha256: '93a5d2eb0d4b169fba912e4b8c40716a49274ad6a32c44614f490b725606b2f9',
    url: 'clipo.drawio-1.1.1.clipoview',
    publisher: 'clipo',
  },
] as const;

export type ViewEntry = (typeof officialViews)[number];
export const viewSize = { 'clipo.canvas': 25183770, 'clipo.drawio': 84674646 } as const;

export function decodeViews(text: string): ViewEntry[] {
  if (text.length > 262144) throw Error('size');
  const value: unknown = JSON.parse(text);
  if (
    !Array.isArray(value) ||
    value.length > officialViews.length ||
    JSON.stringify(value, null, 2) + '\n' !== text
  )
    throw Error('integrity');
  const seen = new Set();
  return value.map((row) => {
    const trusted = officialViews.find((item) => JSON.stringify(item) === JSON.stringify(row));
    if (!trusted || seen.has(trusted.id)) throw Error('integrity');
    seen.add(trusted.id);
    return trusted;
  });
}
