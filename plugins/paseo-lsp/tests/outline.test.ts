import assert from 'node:assert/strict';
import { test } from 'node:test';
import { focusedFile, outlineRows, rowOf, samePath, symbolAt, symbolKind } from '../client/outline.ts';
import { fileItems, fuzzyMatch, nameRange, symbolTarget, workspaceItems } from '../client/symbol-match.ts';
import type { OutlineSymbol } from '../shared/contracts.ts';

const range = (start: number, end: number) => ({ start: { line: start, character: 0 }, end: { line: end, character: 80 } });
const symbol = (name: string, depth: number, start: number, end: number, kind = 12): OutlineSymbol => ({ name, kind, depth, range: range(start, end), selection: { start: { line: start, character: 4 }, end: { line: start, character: 4 + name.length } } });
// class Greeter { greet() {} wave() { const hand } }  function greet() {}  class Other { greet() {} }
const symbols = [symbol('Greeter', 0, 0, 9, 5), symbol('greet', 1, 1, 3, 6), symbol('wave', 1, 4, 8, 6), symbol('hand', 2, 5, 5, 13), symbol('greet', 0, 10, 12), symbol('Other', 0, 13, 16, 5), symbol('greet', 1, 14, 15, 6)];

test('outline rows fold by a key that follows names, not positions', () => {
  const open = outlineRows(symbols, new Set());
  assert.deepEqual(open.map(row => [row.symbol.name, row.parent]), [['Greeter', true], ['greet', false], ['wave', true], ['hand', false], ['greet', false], ['Other', true], ['greet', false]]);
  assert.equal(new Set(open.map(row => row.key)).size, symbols.length);
  const greeter = open[0].key;
  assert.deepEqual(outlineRows(symbols, new Set([greeter])).map(row => row.symbol.name), ['Greeter', 'greet', 'Other', 'greet']);
  // The same symbols ten lines further down keep their keys, so the fold survives an edit above them.
  const moved = symbols.map(item => ({ ...item, range: range(item.range.start.line + 10, item.range.end.line + 10) }));
  assert.deepEqual(outlineRows(moved, new Set([greeter])).map(row => row.symbol.name), ['Greeter', 'greet', 'Other', 'greet']);
  assert.deepEqual(outlineRows(symbols, new Set([open[2].key])).map(row => row.symbol.name), ['Greeter', 'greet', 'wave', 'greet', 'Other', 'greet']);
});

test('the cursor marks its innermost symbol, or the folded parent that hides it', () => {
  assert.equal(symbolAt(symbols, { line: 5, character: 3 }), 3);
  assert.equal(symbolAt(symbols, { line: 9, character: 0 }), 0);
  assert.equal(symbolAt(symbols, { line: 17, character: 0 }), -1);
  const open = outlineRows(symbols, new Set());
  assert.equal(rowOf(open, symbols, 3), 3);
  const folded = outlineRows(symbols, new Set([open[0].key]));
  assert.equal(folded[rowOf(folded, symbols, 3)].symbol.name, 'Greeter');
  assert.equal(folded[rowOf(folded, symbols, 6)].symbol.name, 'greet');
  assert.equal(rowOf(folded, symbols, -1), -1);
});

test('layout tabs and editors name the same file', () => {
  assert.ok(samePath('plugins/lsp/client/outline.ts', './plugins/lsp/client/outline.ts'));
  assert.ok(samePath('/home/user/project/src/a.ts', 'src/a.ts'));
  assert.ok(!samePath('src/a.ts', 'src/b.ts'));
  assert.ok(!samePath('xsrc/a.ts', 'src/a.ts'));
  const tab = (id: string, panelId: string, path?: string) => ({ id, paneId: 'main', panelId, params: path ? { path } : {}, locations: ['workspace' as const], title: id, modified: false });
  const state = { panes: [], tabs: [tab('a', 'paseo/agent'), tab('f', 'paseo/file', 'src/a.ts')], focusedPaneId: 'main', focusedTabId: 'f', explorer: { visible: true } };
  assert.equal(focusedFile(state), 'src/a.ts');
  assert.equal(focusedFile({ ...state, focusedTabId: 'a' }), null);
  assert.deepEqual([symbolKind(5).label, symbolKind(12).callable, symbolKind(99).label], ['class', true, 'symbol']);
});

test('the symbol filter matches letters in order and prefers runs and word starts', () => {
  assert.deepEqual(fuzzyMatch('wave', 'waveHand')?.marks, [0, 1, 2, 3]);
  assert.deepEqual(fuzzyMatch('wh', 'waveHand')?.marks, [0, 4]);
  assert.equal(fuzzyMatch('xyz', 'waveHand'), null);
  assert.ok(fuzzyMatch('gre', 'greet')!.score > fuzzyMatch('gre', 'regreet')!.score);
  assert.ok(fuzzyMatch('gt', 'get_token')!.score > fuzzyMatch('gt', 'agent')!.score);
  const all = fileItems(symbols, 'a.ts', '');
  assert.deepEqual(all.map(item => [item.name, item.depth, item.container]), [['Greeter', 0, undefined], ['greet', 1, undefined], ['wave', 1, undefined], ['hand', 2, undefined], ['greet', 0, undefined], ['Other', 0, undefined], ['greet', 1, undefined]]);
  // Filtered items keep source order, drop their depth and name their parent.
  assert.deepEqual(fileItems(symbols, 'a.ts', 'gr').map(item => [item.name, item.depth, item.container]), [['Greeter', 0, undefined], ['greet', 0, 'Greeter'], ['greet', 0, undefined], ['greet', 0, 'Other']]);
  assert.deepEqual(fileItems(symbols, 'a.ts', 'hand')[0].target, { path: 'a.ts', range: symbols[3].selection });
  const [match] = workspaceItems([{ name: 'greet', kind: 12, container: 'Greeter', path: 'src/a.ts', range: range(1, 1) }], 'grt');
  assert.deepEqual([match.path, match.container, match.marks], ['src/a.ts', 'Greeter', [0, 1, 4]]);
});

test('a jump selects the symbol name inside a declaration range', () => {
  const text = 'export async function greetAll() {}\nexport function greet(name: string) { return greeting(name); }\n';
  const line = text.indexOf('export function'), end = text.indexOf('\n', line);
  assert.equal(text.slice(...nameRange(text, line, end, 'greet')), 'greet');
  assert.deepEqual(nameRange(text, line, end, 'greet'), [line + 16, line + 21]);
  // Whole words only, and the part before a parameter list.
  assert.equal(text.slice(...nameRange(text, 0, end, 'greet(name)')), 'greet');
  assert.equal(nameRange(text, 0, end, 'greet')[0], line + 16);
  // A name that is not written in the range keeps the start.
  assert.deepEqual(nameRange(text, line, end, 'constructor'), [line, line]);
  assert.deepEqual(nameRange('größe = 1', 0, 9, 'größe'), [0, 5]);
  assert.deepEqual(symbolTarget('a.ts', symbols[1]), { path: 'a.ts', range: symbols[1].selection });
  const flat = { ...symbols[1], selection: { start: symbols[1].range.start, end: symbols[1].range.start } };
  assert.deepEqual(symbolTarget('a.ts', flat), { path: 'a.ts', range: flat.range, name: 'greet' });
  assert.equal(workspaceItems([{ name: 'greet', kind: 12, path: 'a.ts', range: range(1, 1) }], 'g')[0].target.name, 'greet');
});
