import type { PluginWorkspaceLayoutState } from '@getpaseo/plugin/client';
import type { OutlineSymbol } from '../shared/contracts.ts';
import type { Binding } from './native.ts';

type Point = OutlineSymbol['range']['start'];
// LSP SymbolKind: a Lucide icon and a name for each kind. Callables take the accent colour.
const kinds: Record<number, [icon: string, label: string]> = {
  1: ['File', 'file'], 2: ['Package', 'module'], 3: ['Braces', 'namespace'], 4: ['Package', 'package'], 5: ['Box', 'class'],
  6: ['SquareFunction', 'method'], 7: ['Wrench', 'property'], 8: ['Tag', 'field'], 9: ['SquareFunction', 'constructor'],
  10: ['ListOrdered', 'enum'], 11: ['Component', 'interface'], 12: ['SquareFunction', 'function'], 13: ['Variable', 'variable'],
  14: ['Hash', 'constant'], 15: ['Type', 'string'], 16: ['Hash', 'number'], 17: ['ToggleLeft', 'boolean'], 18: ['Brackets', 'array'],
  19: ['Braces', 'object'], 20: ['KeyRound', 'key'], 21: ['Circle', 'null'], 22: ['CircleDot', 'enum member'], 23: ['Cuboid', 'struct'],
  24: ['Zap', 'event'], 25: ['Plus', 'operator'], 26: ['Type', 'type parameter'],
};
export function symbolKind(kind: number) {
  const [icon, label] = kinds[kind] ?? ['Circle', 'symbol'];
  return { icon, label, callable: kind === 6 || kind === 9 || kind === 12 };
}

// Keys follow the names of a symbol and its parents, so a folded symbol stays folded while edits move it.
export type OutlineRow = { symbol: OutlineSymbol; index: number; key: string; parent: boolean };
export function outlineRows(symbols: OutlineSymbol[], folded: ReadonlySet<string>): OutlineRow[] {
  const rows: OutlineRow[] = [], ancestors: string[] = [], counts = new Map<string, number>();
  let hidden = Infinity;
  symbols.forEach((symbol, index) => {
    ancestors.length = Math.min(ancestors.length, symbol.depth);
    const base = [...ancestors, symbol.name].join('\u0000');
    const count = counts.get(base) ?? 0;
    counts.set(base, count + 1);
    ancestors.push(`${symbol.name}\u0000${count}`);
    if (symbol.depth > hidden) return;
    hidden = Infinity;
    const parent = (symbols[index + 1]?.depth ?? -1) > symbol.depth;
    const key = `${base}\u0000${count}`;
    rows.push({ symbol, index, key, parent });
    if (parent && folded.has(key)) hidden = symbol.depth;
  });
  return rows;
}

const before = (a: Point, b: Point) => a.line - b.line || a.character - b.character;
// The innermost symbol whose range holds the point, as an index into `symbols`, or -1.
export function symbolAt(symbols: OutlineSymbol[], point: Point) {
  let found = -1;
  symbols.forEach((symbol, index) => { if (before(symbol.range.start, point) <= 0 && before(point, symbol.range.end) <= 0) found = index; });
  return found;
}
// The row that shows the symbol, or else the folded parent that hides it: in source order, that parent is the last
// row before the symbol with a smaller depth, since everything between them is hidden too.
export function rowOf(rows: OutlineRow[], symbols: OutlineSymbol[], index: number) {
  if (index < 0) return -1;
  let found = -1;
  rows.forEach((row, at) => { if (row.index === index || (row.index < index && row.symbol.depth < symbols[index].depth)) found = at; });
  return found;
}

// The file of the focused pane's tab, or of the tab shown over the workspace on a phone.
export function focusedFile(state: PluginWorkspaceLayoutState) {
  const tab = state.tabs.find(item => item.id === state.focusedTabId);
  return tab?.panelId === 'paseo/file' ? String(tab.params.path) : null;
}
// Layout tabs and editors may name a file relative to the workspace or by its absolute path.
export function samePath(a: string, b: string) {
  const clean = (path: string) => path.replace(/\\/g, '/').replace(/^(\.\/)+/, '');
  const left = clean(a), right = clean(b);
  return left === right || left.endsWith(`/${right}`) || right.endsWith(`/${left}`);
}
// The editor that shows a file: the focused one first, then a visible one.
export function editorFor(bindings: Binding[], path: string) {
  const matches = bindings.filter(binding => samePath(binding.path, path));
  return matches.find(binding => binding.view.hasFocus) ?? matches.find(binding => binding.element.getClientRects().length > 0) ?? matches[0];
}
