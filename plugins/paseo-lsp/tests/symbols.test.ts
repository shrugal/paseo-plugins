import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Languages } from '../server/languages.ts';
import { outlineSymbols, workspaceMatches, rankMatches } from '../server/symbols.ts';
import { nameRange } from '../client/symbol-match.ts';
import { positionOffset } from '../shared/contracts.ts';

const until = async (done: () => boolean, ms = 20_000) => { for (const end = Date.now() + ms; !done(); await new Promise(resolve => setTimeout(resolve, 50))) if (Date.now() > end) throw new Error('Timed out'); };
const at = (line: number, character: number, endLine = line, endCharacter = character + 1) => ({ start: { line, character }, end: { line: endLine, character: endCharacter } });
async function workspace(files: Record<string, string>, servers: unknown) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'paseo-symbols-')));
  await mkdir(join(root, '.paseo'), { recursive: true });
  await writeFile(join(root, '.paseo/lsp.json'), JSON.stringify({ servers }));
  for (const [path, text] of Object.entries(files)) await writeFile(join(root, path), text);
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test('document symbols become one list in source order with depths', () => {
  const tree = outlineSymbols('/w/a.ts', [
    { name: 'greet', detail: '', kind: 12, range: at(4, 0, 4, 52), selectionRange: at(4, 16, 4, 21), children: [] },
    { name: 'Greeter', detail: 'class', kind: 5, range: at(0, 0, 3, 1), selectionRange: at(0, 13, 0, 20), children: [
      { name: 'greet', kind: 6, range: at(2, 2, 2, 61), selectionRange: at(2, 2, 2, 7) },
      { name: 'greeting', kind: 99, range: at(1, 2, 1, 18), selectionRange: at(1, 2, 1, 10) },
      { name: 'broken' },
    ] },
  ]);
  assert.deepEqual(tree.symbols.map(symbol => [symbol.name, symbol.depth, symbol.kind, symbol.detail]), [['Greeter', 0, 5, 'class'], ['greeting', 1, 13, undefined], ['greet', 1, 6, undefined], ['greet', 0, 12, undefined]]);
  assert.deepEqual(tree.symbols[0].selection, at(0, 13, 0, 20));
  // Flat lists nest by range, keep only this file and select only each symbol's start.
  const file = resolve('/w/a.py'), uri = pathToFileURL(file).href;
  const flat = outlineSymbols(file, [
    { name: 'greet', kind: 12, location: { uri, range: at(4, 0, 5, 15) } },
    { name: 'Greeter', kind: 5, location: { uri, range: at(0, 0, 2, 19) } },
    { name: 'method', kind: 6, containerName: 'Greeter', location: { uri, range: at(1, 4, 2, 19) } },
    { name: 'elsewhere', kind: 12, location: { uri: pathToFileURL(resolve('/w/b.py')).href, range: at(0, 0) } },
  ]);
  assert.deepEqual(flat.symbols.map(symbol => [symbol.name, symbol.depth]), [['Greeter', 0], ['method', 1], ['greet', 0]]);
  assert.deepEqual(flat.symbols[1].selection, at(1, 4, 1, 4));
  if (process.platform === 'win32') assert.equal(outlineSymbols(file, [{ name: 'greet', kind: 12, location: { uri: uri.replace(/^file:\/\/\/(\w):/, (_, drive) => `file:///${drive.toLowerCase()}%3A`), range: at(4, 0) } }]).symbols.length, 1, 'servers write drive letters their own way');
  assert.deepEqual(outlineSymbols('/w/a.py', null), { symbols: [], omitted: 0 });
  const many = outlineSymbols('/w/a.py', Array.from({ length: 5002 }, (_, index) => ({ name: `s${index}`, kind: 13, range: at(index, 0), selectionRange: at(index, 0) })));
  assert.deepEqual([many.symbols.length, many.omitted], [5000, 2]);
});

test('workspace matches drop symbols outside the workspace and rank exact names first', async () => {
  const { root, cleanup } = await workspace({ 'a.ts': '' }, {});
  try {
    const result = await workspaceMatches(root, [
      { name: 'greeting', kind: 7, containerName: 'Greeter', location: { uri: pathToFileURL(join(root, 'a.ts')).href, range: at(1, 2, 1, 18) } },
      { name: 'greet', kind: 12, location: { uri: pathToFileURL(join(root, 'a.ts')).href, range: at(4, 0, 4, 52) } },
      { name: 'greet', kind: 12, location: { uri: pathToFileURL('/usr/lib/node_modules/x/index.d.ts').href, range: at(0, 0) } },
      { name: 'remote', kind: 12, location: { uri: 'untitled:Untitled-1', range: at(0, 0) } },
      { name: 'invalid' },
    ]);
    assert.equal(result.omitted, 2);
    assert.deepEqual(result.matches, [
      { name: 'greeting', kind: 7, container: 'Greeter', path: 'a.ts', range: at(1, 2, 1, 18) },
      { name: 'greet', kind: 12, path: 'a.ts', range: at(4, 0, 4, 52) },
    ]);
    assert.deepEqual(rankMatches([...result.matches, { ...result.matches[1], name: 'Regreet' }, { ...result.matches[1], name: 'g_r_e_e_t' }], 'GREET').map(match => match.name), ['greet', 'greeting', 'Regreet', 'g_r_e_e_t']);
  } finally { await cleanup(); }
});

test('workspace search merges every server and reports slow or unavailable ones', { timeout: 30_000 }, async () => {
  const server = fileURLToPath(new URL('./recording-server.mjs', import.meta.url));
  const servers = (root: string) => ({
    python: { command: process.execPath, args: [server, join(root, 'python.trace')], languages: { py: 'python' }, initializationOptions: { root: pathToFileURL(root).href, symbols: [{ name: 'greeting', kind: 13, location: { uri: '{root}/a.py', range: at(0, 0) } }] } },
    go: { command: process.execPath, args: [server, join(root, 'go.trace')], languages: { go: 'go' }, initializationOptions: { root: pathToFileURL(root).href, symbols: [{ name: 'greet', kind: 12, location: { uri: '{root}/b.go', range: at(2, 5) } }] } },
    slow: { command: process.execPath, args: [server, join(root, 'slow.trace')], languages: { rs: 'rust' }, initializationOptions: { root: pathToFileURL(root).href, symbols: [], symbolDelay: 2_000 } },
    plain: { command: process.execPath, args: [server, join(root, 'plain.trace')], languages: { ts: 'typescript' } },
  });
  const { root, cleanup } = await workspace({ 'a.py': 'greeting = 1\n', 'b.go': 'package b\n' }, {});
  await writeFile(join(root, '.paseo/lsp.json'), JSON.stringify({ servers: servers(root) }));
  const languages = new Languages();
  try {
    const result = await languages.workspaceSymbols(root, 'editor', 'greet', [{ path: 'a.py', text: 'greeting = 1\n' }], 500);
    assert.deepEqual(result.matches.map(match => [match.name, match.path]), [['greet', 'b.go'], ['greeting', 'a.py']]);
    assert.deepEqual(result.notes.sort(), ['"plain" does not search the workspace.', '"slow" did not answer within 0.5 seconds.']);
    const trace = (await readFile(join(root, 'python.trace'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(trace.filter(entry => entry.event === 'workspaceSymbol').map(entry => entry.query), ['greet']);
  } finally { await languages.dispose(); await cleanup(); }
});

test('servers load while they report progress, and quiet ones for their first seconds', { timeout: 30_000 }, async () => {
  const server = fileURLToPath(new URL('./recording-server.mjs', import.meta.url));
  const { root, cleanup } = await workspace({}, {});
  await writeFile(join(root, '.paseo/lsp.json'), JSON.stringify({ servers: {
    indexing: { command: process.execPath, args: [server, join(root, 'indexing.trace')], languages: { py: 'python' }, initializationOptions: { root: pathToFileURL(root).href, symbols: [], progress: 1000 } },
    quiet: { command: process.execPath, args: [server, join(root, 'quiet.trace')], languages: { go: 'go' }, initializationOptions: { root: pathToFileURL(root).href, symbols: [] } },
  } }));
  const languages = new Languages(), controller = new AbortController(), start = Date.now();
  const states: { at: number; loading: string[] }[] = [];
  try {
    await languages.watchLoading(root, 'editor', loading => states.push({ at: Date.now() - start, loading }), controller.signal);
    await languages.watchLoading(root, 'other', loading => assert.deepEqual(loading, []), controller.signal);
    // The search starts both servers; an empty answer from a loading server carries no note.
    const result = await languages.workspaceSymbols(root, 'editor', 'greet', []);
    assert.deepEqual(result.notes, []);
    await until(() => states.length > 1 && !states.at(-1)!.loading.length).catch(() => { throw new Error(`Still loading: ${JSON.stringify(states)}`); });
    // The servers start one after the other, then the one that reports progress finishes first.
    assert.deepEqual(states.at(0)!.loading, []);
    const [both, quiet, done] = states.slice(-3);
    assert.deepEqual([both.loading, quiet.loading, done.loading], [['indexing', 'quiet'], ['quiet'], []]);
    // Progress ends the load of the server that reports it; the quiet one gets five seconds.
    assert.ok(quiet.at < 4000 && done.at >= 4900, JSON.stringify(states));
  } finally { controller.abort(); await languages.dispose(); await cleanup(); }
});

test('typescript-language-server lists file symbols and searches the workspace once a file is open', { timeout: 60_000 }, async () => {
  const config = { languages: { ts: 'typescript' }, initializationOptions: { tsserver: { useSyntaxServer: 'never' } }, command: process.execPath, args: [createRequire(import.meta.url).resolve('typescript-language-server/lib/cli.mjs'), '--stdio'] };
  const source = 'export class Greeter {\n  greeting = "hi";\n  greet(name: string) { return name; }\n}\nexport function greet(name: string) { return name; }\n';
  const { root, cleanup } = await workspace({ 'tsconfig.json': JSON.stringify({ include: ['*.ts'] }), 'symbol.ts': source, 'usage.ts': 'export const message = 1;\n' }, { typescript: config });
  const languages = new Languages();
  try {
    const outline = await languages.symbols(root, 'editor', 'symbol.ts', [{ path: 'symbol.ts', text: source }]);
    assert.deepEqual(outline.symbols.map(symbol => [symbol.name, symbol.depth]), [['Greeter', 0], ['greeting', 1], ['greet', 1], ['greet', 0]]);
    assert.deepEqual(outline.symbols[3].selection, at(4, 16, 4, 21));
    const closed = await languages.workspaceSymbols(root, 'search', 'greet', []);
    assert.deepEqual(closed, { matches: [], omitted: 0, notes: ['"typescript" searches only once one of its files is open.'] });
    const open = await languages.workspaceSymbols(root, 'search', 'greet', [{ path: 'usage.ts', text: 'export const message = 1;\n' }]);
    assert.deepEqual(open.matches.slice(0, 2).map(match => [match.name, match.kind, match.path, match.range.start]), [['greet', 6, 'symbol.ts', { line: 2, character: 2 }], ['greet', 12, 'symbol.ts', { line: 4, character: 0 }]]);
    // tsserver sends the whole declaration; the jump selects the name inside it.
    const declaration = open.matches[1].range;
    const [from, to] = nameRange(source, positionOffset(source, declaration.start), positionOffset(source, declaration.end), 'greet');
    assert.deepEqual([from, source.slice(from, to)], [positionOffset(source, { line: 4, character: 16 }), 'greet']);
  } finally { await languages.dispose(); await cleanup(); }
});

test('basedpyright searches files that no editor has open', { timeout: 60_000 }, async () => {
  const config = { languages: { py: 'python' }, command: process.execPath, args: [createRequire(import.meta.url).resolve('basedpyright/langserver.index.js'), '--stdio'] };
  const { root, cleanup } = await workspace({ 'symbol.py': 'def greet(name: str) -> str:\n    return name\n', 'other.py': 'class Farewell:\n    def wave(self, hand: str) -> None: ...\n' }, { python: config });
  const languages = new Languages();
  try {
    // A server that starts for the search reads the workspace in the background, so the first answer can be empty;
    // once it no longer counts as loading, a search finds the symbol.
    const controller = new AbortController();
    let loading: string[] = [];
    await languages.watchLoading(root, 'search', names => { loading = names; }, controller.signal);
    await languages.workspaceSymbols(root, 'search', 'wave', []);
    assert.deepEqual(loading, ['python']);
    await until(() => !loading.length);
    controller.abort();
    const result = await languages.workspaceSymbols(root, 'search', 'wave', []);
    assert.deepEqual(result.matches, [{ name: 'wave', kind: 6, container: 'Farewell', path: 'other.py', range: at(1, 8, 1, 12) }]);
    const outline = await languages.symbols(root, 'search', 'other.py', [{ path: 'other.py', text: 'class Farewell:\n    def wave(self, hand: str) -> None: ...\n' }]);
    assert.deepEqual(outline.symbols.map(symbol => [symbol.name, symbol.depth]), [['Farewell', 0], ['wave', 1], ['hand', 2]]);
  } finally { await languages.dispose(); await cleanup(); }
});
