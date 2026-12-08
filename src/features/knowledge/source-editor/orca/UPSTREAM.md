# Upstream attribution

The knowledge editor adapts [Orca v1.4.287](https://github.com/stablyai/orca/tree/v1.4.287),
commit `2b532cbb78828706c43415fb5052adddca152c19`. See [the upstream MIT license](upstream/LICENSE).

Upstream paths below are relative to `src/renderer/src/components/editor/`:

| Clipo | Orca reference | Adaptation |
| --- | --- | --- |
| `upstream/sourceReconcile.ts` | `rich-markdown/document/rich-markdown-source-reconcile.ts` | Bounded canonical diff plus fuzzy patch; Clipo requires independent parse and block byte proofs, and never auto-saves the canonical fallback. |
| `upstream/blockSource.ts` | `rich-markdown/document/rich-markdown-block-source.ts` | Lexer spans and ProseMirror equality; align a single replacement by position when blocks repeat and reject ambiguous mappings. |
| `draftMode.ts`, `OrcaRichDocument.tsx` | `rich-markdown/document/rich-markdown-serialization-commit.ts`, `rich-markdown/instance/rich-markdown-editor-config.ts`, `rich-markdown/instance/RichMarkdownEditorSurface.tsx` | Stable rich document and original/canonical baselines. Clipo verifies synchronously on explicit save or Markdown mode handoff; edits only mark the document dirty. No Electron/worktree integration. |
| `upstream/tableKeyboard.ts` | `rich-markdown/tables/rich-markdown-table-tab.ts`, `rich-markdown-table-enter.ts`, `rich-markdown/commands/rich-markdown-key-handler.ts` | Grid navigation and IME guard; Clipo limits one editable paragraph per GFM cell. |
| `upstream/slashCommands.ts` | `rich-markdown/commands/rich-markdown-slash-commands.tsx`, `rich-markdown-slash-command-catalog.tsx` | Portable command subset with bilingual filtering; no Electron pickers. |
| `upstream/detailsMarkdown.ts`, `detailsExtension.ts`, `detailsSourceProof.ts` | `rich-markdown/details/details-markdown-html.ts`, `rich-markdown/details/rich-markdown-details-extension.ts` | Orca's details/summary envelope, Markdown body, heading variants and persisted disclosure state; scoped HTML admission and recursive source-byte protection. |
| `createOrcaExtensions.ts` | `markdown/render-mode/markdown-rich-mode.ts`, `rich-markdown/lists/rich-markdown-ordered-list.ts`, `rich-markdown/lists/rich-markdown-task-list.ts` | Validate the same lexer tokens Tiptap consumes and reuse the parsed document for mounting. Skip impossible list matches and limit the ordered-list parser to its own block. Defer round-trip and source-block verification to save. |
| `markdownBlockTokenizer.ts` | `rich-markdown/document/tiptap-marked-facade.ts` | Applies Orca's marker prefilter approach to hot Marked 17 block rules. Rules with possible matches still use Marked's original tokenizer. |

Clipo uses Tiptap for rich editing. Its Markdown source pane follows Orca's lazy-loaded Monaco model, word wrap, and per-pane lifecycle in [\`EditorEditFileSurface.tsx\`](https://github.com/stablyai/orca/blob/v1.4.287/src/renderer/src/components/editor/panel/EditorEditFileSurface.tsx) and [\`monaco/MonacoEditor.tsx\`](https://github.com/stablyai/orca/blob/v1.4.287/src/renderer/src/components/editor/monaco/MonacoEditor.tsx). Clipo uses Monaco's standalone API and ships its worker with the frontend.
No Orca package-manager patches, deployment configuration, app settings, or storage keys were added.
