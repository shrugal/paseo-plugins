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
const symbolKinds = Object.keys(kinds).map(Number);
export function symbolKind(kind: number) {
  const [icon, label] = kinds[kind] ?? ['Circle', 'symbol'];
  return { icon, label, callable: kind === 6 || kind === 9 || kind === 12 };
}

// The kinds in a file or a list of matches, in LSP order, and how many symbols have each.
export function outlineKinds(symbols: readonly { kind: number }[]) {
  const counts = new Map<number, number>();
  for (const symbol of symbols) counts.set(symbol.kind, (counts.get(symbol.kind) ?? 0) + 1);
  return [...counts].sort(([a], [b]) => a - b).map(([kind, count]) => ({ kind, count }));
}
// The kind filter of the outline and the symbol dialogs is the list of hidden kinds. A press hides or shows one kind;
// a hold shows only one, hiding every other kind rather than only those present, so it holds in other files too.
export const toggleKind = (hidden: readonly number[], kind: number) => hidden.includes(kind) ? hidden.filter(item => item !== kind) : [...hidden, kind].sort((a, b) => a - b);
export const onlyKind = (kind: number) => symbolKinds.filter(item => item !== kind);

// Siblings sort by source position or by name; the tree keeps its shape either way. A symbol of a hidden kind still
// shows, as context, while one of its descendants does.
export type OutlineView = { sort?: 'position' | 'name'; hidden?: ReadonlySet<number> };
// Keys follow the names of a symbol and its parents, so a folded symbol stays folded while edits move it.
export type OutlineRow = { symbol: OutlineSymbol; index: number; key: string; parent: boolean; context: boolean };
type Node = { symbol: OutlineSymbol; index: number; key: string; shown: boolean; kept: boolean; children: Node[] };
const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export function outlineRows(symbols: OutlineSymbol[], folded: ReadonlySet<string>, view: OutlineView = {}): OutlineRow[] {
  const nodes: Node[] = [], roots: Node[] = [], stack: Node[] = [], counts = new Map<string, number>();
  symbols.forEach((symbol, index) => {
    while ((stack.at(-1)?.symbol.depth ?? -1) >= symbol.depth) stack.pop();
    const parent = stack.at(-1);
    const base = parent ? `${parent.key}\u0000${symbol.name}` : symbol.name;
    const count = counts.get(base) ?? 0;
    counts.set(base, count + 1);
    const node: Node = { symbol, index, key: `${base}\u0000${count}`, shown: !view.hidden?.has(symbol.kind), kept: false, children: [] };
    (parent?.children ?? roots).push(node);
    nodes.push(node); stack.push(node);
  });
  // Children follow their parent, so going backwards settles every child first.
  for (const node of nodes.reverse()) node.kept = node.shown || node.children.some(child => child.kept);
  const rows: OutlineRow[] = [];
  const add = (siblings: Node[]) => {
    const kept = siblings.filter(node => node.kept);
    if (view.sort === 'name') kept.sort((a, b) => names.compare(a.symbol.name, b.symbol.name) || a.index - b.index);
    for (const { symbol, index, key, shown, children } of kept) {
      const parent = children.some(child => child.kept);
      rows.push({ symbol, index, key, parent, context: !shown });
      if (parent && !folded.has(key)) add(children);
    }
  };
  add(roots);
  return rows;
}

// The fold button steps from all open to the first level to all folded and back, skipping a step that would change
// nothing. Level `depth` folds every parent at that depth or deeper. A state between them steps to all open. Only the
// folds of shown parents change, so those of parents the filter hides stay.
export type FoldStep = { label: string; icon: string; folded: ReadonlySet<string> };
const levels = [[Infinity, 'Expand all', 'ChevronsUpDown'], [1, 'Collapse to the first level', 'ListCollapse'], [0, 'Collapse all', 'ChevronsDownUp']] as const;
export function nextFold(symbols: OutlineSymbol[], folded: ReadonlySet<string>, view: OutlineView = {}): FoldStep | undefined {
  const parents = outlineRows(symbols, new Set(), view).filter(row => row.parent);
  if (!parents.length) return undefined;
  const current = parents.filter(row => folded.has(row.key)).length;
  const steps = levels.map(([depth, label, icon]) => ({ label, icon, keys: parents.filter(row => row.symbol.depth >= depth).map(row => row.key) }));
  const same = (keys: string[]) => keys.length === current && keys.every(key => folded.has(key));
  const at = steps.findIndex(step => same(step.keys));
  const step = [1, 2].map(offset => steps[(at + offset) % steps.length]).find(item => !same(item.keys))!;
  const shown = new Set(parents.map(row => row.key));
  return { label: step.label, icon: step.icon, folded: new Set([...[...folded].filter(key => !shown.has(key)), ...step.keys]) };
}

const before = (a: Point, b: Point) => a.line - b.line || a.character - b.character;
// The innermost symbol whose range holds the point, as an index into `symbols`, or -1.
export function symbolAt(symbols: OutlineSymbol[], point: Point) {
  let found = -1;
  symbols.forEach((symbol, index) => { if (before(symbol.range.start, point) <= 0 && before(point, symbol.range.end) <= 0) found = index; });
  return found;
}
// The row that shows the symbol, or else the nearest parent that does, being folded or kept for context. In source
// order, the parents are the symbols before it with ever smaller depths.
export function rowOf(rows: OutlineRow[], symbols: OutlineSymbol[], index: number) {
  const at = new Map(rows.map((row, position) => [row.index, position]));
  for (let depth = Infinity; index >= 0; index--) {
    if (symbols[index].depth >= depth) continue;
    depth = symbols[index].depth;
    const found = at.get(index);
    if (found !== undefined) return found;
  }
  return -1;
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
