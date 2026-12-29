import { parser as python } from '@lezer/python';
import { parser as javascript } from '@lezer/javascript';
import { classHighlighter, highlightTree } from '@lezer/highlight';
import { hostModules } from './metro.ts';

type Tokens = { from: number; to: number; classes: string }[];
export type CodeHighlighter = (text: string, language: string) => Tokens | undefined;

const typescript = javascript.configure({ dialect: 'ts jsx' });
export function codeTokens(text: string, language: string) {
  const name = language.toLowerCase().split('.').at(-1)!;
  const parser = /^(py|pyi|python)$/.test(name) ? python : /^(ts|tsx|mts|cts|typescript|typescriptreact)$/.test(name) ? typescript : /^(js|jsx|mjs|cjs|javascript|javascriptreact)$/.test(name) ? javascript.configure({ dialect: 'jsx' }) : undefined;
  const tokens: Tokens = [];
  if (parser) highlightTree(parser.parse(text), classHighlighter, (from, to, classes) => tokens.push({ from, to, classes }));
  return tokens;
}

// Paseo's table of editor languages is keyed by file extension; LSP language IDs and fence names map onto it.
const extensions: Record<string, string> = {
  python: 'py', pyi: 'py', typescript: 'ts', typescriptreact: 'tsx', mts: 'ts', cts: 'ts', javascript: 'js', javascriptreact: 'jsx',
  rust: 'rs', golang: 'go', ruby: 'rb', csharp: 'cs', 'c#': 'cs', 'c++': 'cpp', 'objective-c': 'm', 'objective-cpp': 'mm', kotlin: 'kt',
  shell: 'sh', shellscript: 'sh', console: 'sh', markdown: 'md', perl: 'pl', powershell: 'ps1', terraform: 'tf', elixir: 'ex',
  protobuf: 'proto', proto3: 'proto', latex: 'tex', jsonc: 'json', json5: 'json', yml: 'yaml', html: 'html', svelte: 'svelte', vue: 'vue',
};
export function editorLanguage(language: string) {
  if (/[/\\.]/.test(language)) return language;
  const name = language.toLowerCase();
  return extensions[name] ?? name;
}

type Parser = { parse(text: string): unknown };
type Host = {
  languages?: { getLanguageForFile(name: string): { parser: Parser } | null };
  parsers?: { getParserForFile(name: string): Parser | null };
  highlight: { highlightTree(tree: unknown, highlighter: { style(tags: readonly unknown[]): string | null }, putStyle: (from: number, to: number, classes: string) => void): void };
  language: { highlightingFor(state: unknown, tags: readonly unknown[]): string | null };
};
let host: Promise<Host | undefined> | undefined;
function method(candidate: unknown, name: string) { return typeof (candidate as Record<string, unknown> | undefined)?.[name] === 'function'; }
// shortcut: uses Paseo's private table of editor languages, which held only parsers before 0.23, and the editor's
// highlight style, so tooltip code matches the editor's languages and theme. Without them, Python and TypeScript/JavaScript fall back to the bundled parsers.
export function editorHighlighter(state: () => unknown): Promise<CodeHighlighter | undefined> {
  host ??= hostModules({
    languages: { name: 'getLanguageForFile', check: candidate => method(candidate, 'getLanguageForFile') },
    parsers: { name: 'getParserForFile', check: candidate => method(candidate, 'getParserForFile') },
    highlight: { name: 'highlightTree', check: candidate => method(candidate, 'highlightTree') && method(candidate, 'tagHighlighter') },
    language: { name: 'highlightingFor', check: candidate => method(candidate, 'highlightingFor') },
  }).then(found => (found.languages || found.parsers) && found.highlight && found.language ? found as Host : undefined).catch(() => undefined);
  return host.then(modules => modules && ((text, language) => {
    const name = editorLanguage(language), parser = modules.languages ? modules.languages.getLanguageForFile(name)?.parser : modules.parsers?.getParserForFile(name);
    if (!parser) return undefined;
    const tokens: Tokens = [], current = state();
    modules.highlight.highlightTree(parser.parse(text), { style: tags => modules.language.highlightingFor(current, tags) }, (from, to, classes) => tokens.push({ from, to, classes }));
    // No classes at all means the editor's highlighter did not apply; the bundled parsers still color Python and TS/JS.
    return tokens.length ? tokens : undefined;
  }));
}

export function appendCode(parent: HTMLElement, text: string, language: string, highlighter?: CodeHighlighter) {
  let tokens: Tokens | undefined;
  try { tokens = highlighter?.(text, language); } catch { /* A host parser failure falls back to the bundled parsers. */ }
  let position = 0;
  for (const token of tokens ?? codeTokens(text, language)) {
    parent.append(text.slice(position, token.from));
    const span = document.createElement('span'); span.className = token.classes; span.textContent = text.slice(token.from, token.to); parent.append(span);
    position = token.to;
  }
  parent.append(text.slice(position));
}
