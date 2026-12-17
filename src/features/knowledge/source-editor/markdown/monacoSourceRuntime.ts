import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker.js?worker';
import 'monaco-editor/esm/vs/editor/contrib/clipboard/browser/clipboard.js';
import 'monaco-editor/esm/vs/editor/contrib/contextmenu/browser/contextmenu.js';
import 'monaco-editor/esm/vs/editor/contrib/find/browser/findController.js';
import 'monaco-editor/esm/vs/editor/contrib/folding/browser/folding.js';
import 'monaco-editor/esm/vs/basic-languages/markdown/markdown.contribution.js';

globalThis.MonacoEnvironment ??= { getWorker: () => new EditorWorker() };

export { editor } from 'monaco-editor/esm/vs/editor/editor.api.js';
