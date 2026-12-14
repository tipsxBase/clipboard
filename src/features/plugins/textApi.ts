/** Preview API v1. The host supplies one projected string and controls all side effects. */
export type TextTransform = (text: string) => string;

export interface TextPluginManifest {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly apiVersion: 1;
  readonly permissions: readonly [
    'selectedText' | 'knowledge.proposeCreate' | 'editor.replaceSelection',
  ];
}

/** Build a single-file package for local development. This does not grant execution rights. */
export function packageTextPlugin(manifest: TextPluginManifest, expression: string): string {
  return `// ${JSON.stringify(manifest)}\n${expression}`;
}
