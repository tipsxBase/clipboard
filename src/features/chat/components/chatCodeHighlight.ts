import { editor, languages } from 'monaco-editor/esm/vs/editor/editor.api.js';
import type { languages as MonacoLanguages } from 'monaco-editor';

const loadGrammar = {
  cpp: () => import('monaco-editor/esm/vs/basic-languages/cpp/cpp.js'),
  csharp: () => import('monaco-editor/esm/vs/basic-languages/csharp/csharp.js'),
  css: () => import('monaco-editor/esm/vs/basic-languages/css/css.js'),
  go: () => import('monaco-editor/esm/vs/basic-languages/go/go.js'),
  html: () => import('monaco-editor/esm/vs/basic-languages/html/html.js'),
  java: () => import('monaco-editor/esm/vs/basic-languages/java/java.js'),
  javascript: () => import('monaco-editor/esm/vs/basic-languages/javascript/javascript.js'),
  kotlin: () => import('monaco-editor/esm/vs/basic-languages/kotlin/kotlin.js'),
  markdown: () => import('monaco-editor/esm/vs/basic-languages/markdown/markdown.js'),
  php: () => import('monaco-editor/esm/vs/basic-languages/php/php.js'),
  python: () => import('monaco-editor/esm/vs/basic-languages/python/python.js'),
  ruby: () => import('monaco-editor/esm/vs/basic-languages/ruby/ruby.js'),
  rust: () => import('monaco-editor/esm/vs/basic-languages/rust/rust.js'),
  shell: () => import('monaco-editor/esm/vs/basic-languages/shell/shell.js'),
  sql: () => import('monaco-editor/esm/vs/basic-languages/sql/sql.js'),
  swift: () => import('monaco-editor/esm/vs/basic-languages/swift/swift.js'),
  typescript: () => import('monaco-editor/esm/vs/basic-languages/typescript/typescript.js'),
  xml: () => import('monaco-editor/esm/vs/basic-languages/xml/xml.js'),
  yaml: () => import('monaco-editor/esm/vs/basic-languages/yaml/yaml.js'),
} satisfies Record<string, () => Promise<{ language: MonacoLanguages.IMonarchLanguage }>>;

type Grammar = keyof typeof loadGrammar;
const aliases: Record<string, Grammar> = {
  bash: 'shell',
  c: 'cpp',
  'c++': 'cpp',
  cs: 'csharp',
  'c#': 'csharp',
  js: 'javascript',
  json: 'javascript',
  jsonc: 'javascript',
  jsx: 'javascript',
  md: 'markdown',
  py: 'python',
  rb: 'ruby',
  rs: 'rust',
  sh: 'shell',
  ts: 'typescript',
  tsx: 'typescript',
  yml: 'yaml',
  zsh: 'shell',
};
const registrations = new Map<Grammar, Promise<string>>();

async function registerGrammar(grammar: Grammar) {
  // The source editor has its own registrations. Using separate IDs leaves its state alone.
  const id = `chat-${grammar}`;
  const { language } = await loadGrammar[grammar]();
  languages.register({ id });
  languages.setMonarchTokensProvider(id, language);
  return id;
}

export async function highlightChatCode(source: string, language: string) {
  const grammar = Object.prototype.hasOwnProperty.call(aliases, language)
    ? aliases[language]
    : (language as Grammar);
  if (!Object.prototype.hasOwnProperty.call(loadGrammar, grammar)) return;
  let registration = registrations.get(grammar);
  if (!registration) {
    registration = registerGrammar(grammar);
    registrations.set(grammar, registration);
    registration.catch(() => registrations.delete(grammar));
  }
  const id = await registration;
  return editor.tokenize(source, id);
}
