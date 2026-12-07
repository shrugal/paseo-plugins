import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { range, type OutlineSymbol, type SymbolMatch } from '../shared/contracts.ts';
import { contained } from './files.ts';

type Range = z.output<typeof range>;
type Point = Range['start'];
export const MAX_SYMBOLS = 5000, MAX_DEPTH = 31, MAX_MATCHES = 200;
// Unknown kinds from newer servers show as variables rather than failing the whole answer.
const kind = z.number().int().min(1).max(26).catch(13);
const name = z.string().transform(value => value.slice(0, 1000));
const tree = z.object({ name, detail: z.string().nullish(), kind, range, selectionRange: range, children: z.array(z.unknown()).nullish() });
const information = z.object({ name, kind, containerName: z.string().nullish(), location: z.object({ uri: z.string(), range: range.optional() }) });
const before = (a: Point, b: Point) => a.line - b.line || a.character - b.character;
const contains = (outer: Range, inner: Range) => before(outer.start, inner.start) <= 0 && before(inner.end, outer.end) <= 0;
const collapsed = (point: Point): Range => ({ start: point, end: point });
function samePath(uri: string, absolute: string) { try { return uri.startsWith('file:') && fileURLToPath(uri) === absolute; } catch { return false; } }

// Servers answer with a DocumentSymbol tree or a flat SymbolInformation list. Both become one list in source order,
// where a symbol's children follow it with a greater depth. A flat list is nested by range. Its range often covers the
// whole declaration, so its selection is left empty and the client looks for the name inside the range.
export function outlineSymbols(absolute: string, value: unknown): { symbols: OutlineSymbol[]; omitted: number } {
  const items = z.array(z.unknown()).nullable().parse(value) ?? [];
  const symbols: OutlineSymbol[] = [];
  let omitted = 0;
  const add = (symbol: OutlineSymbol) => { if (symbols.length < MAX_SYMBOLS) symbols.push(symbol); else omitted++; };
  if (items.some(item => typeof item === 'object' && item !== null && 'location' in item)) {
    const entries = items.flatMap(item => {
      const parsed = information.safeParse(item);
      return parsed.success && parsed.data.location.range && samePath(parsed.data.location.uri, absolute) ? [{ ...parsed.data, range: parsed.data.location.range }] : [];
    }).sort((a, b) => before(a.range.start, b.range.start) || before(b.range.end, a.range.end));
    const parents: Range[] = [];
    for (const entry of entries) {
      while (parents.length && !contains(parents.at(-1)!, entry.range)) parents.pop();
      if (parents.length > MAX_DEPTH) { omitted++; continue; }
      add({ name: entry.name, kind: entry.kind, depth: parents.length, range: entry.range, selection: collapsed(entry.range.start) });
      parents.push(entry.range);
    }
    return { symbols, omitted };
  }
  const walk = (values: unknown[], depth: number) => {
    const nodes = values.flatMap(value => { const parsed = tree.safeParse(value); return parsed.success ? [parsed.data] : []; })
      .sort((a, b) => before(a.range.start, b.range.start));
    for (const node of nodes) {
      add({ name: node.name, ...(node.detail ? { detail: node.detail.slice(0, 1000) } : {}), kind: node.kind, depth, range: node.range, selection: node.selectionRange });
      if (!node.children?.length) continue;
      if (depth < MAX_DEPTH) walk(node.children, depth + 1); else omitted += node.children.length;
    }
  };
  walk(items, 0);
  return { symbols, omitted };
}

// Workspace symbols outside the workspace, such as library definitions, are dropped as navigation drops them.
// A match keeps the range the server sent, which can be the whole declaration; the client selects the name inside it.
export async function workspaceMatches(root: string, value: unknown): Promise<{ matches: SymbolMatch[]; omitted: number }> {
  const items = z.array(z.unknown()).nullable().parse(value) ?? [];
  const matches: SymbolMatch[] = [];
  const paths = new Map<string, string | undefined>();
  let omitted = 0;
  for (const item of items) {
    const parsed = information.safeParse(item);
    if (!parsed.success) continue;
    if (matches.length >= 1000) { omitted++; continue; }
    const { uri, range: at } = parsed.data.location;
    if (!paths.has(uri)) {
      try { if (!uri.startsWith('file:')) throw new Error('Not a workspace file'); paths.set(uri, (await contained(root, fileURLToPath(uri))).path); }
      catch { paths.set(uri, undefined); }
    }
    const path = paths.get(uri);
    if (path === undefined) { omitted++; continue; }
    matches.push({ name: parsed.data.name, kind: parsed.data.kind, ...(parsed.data.containerName ? { container: parsed.data.containerName.slice(0, 1000) } : {}), path, range: at ?? collapsed({ line: 0, character: 0 }) });
  }
  return { matches, omitted };
}

// Each server ranks its own matches; merged, exact names come first, then prefixes, then other matches.
export function rankMatches(matches: SymbolMatch[], query: string) {
  const search = query.toLowerCase();
  const score = (name: string) => { const value = name.toLowerCase(); return value === search ? 0 : value.startsWith(search) ? 1 : value.includes(search) ? 2 : 3; };
  return matches.map((match, index) => ({ match, index, score: score(match.name) })).sort((a, b) => a.score - b.score || a.index - b.index).map(item => item.match);
}
