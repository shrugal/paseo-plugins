import type { OutlineSymbol, SymbolMatch, Target } from '../shared/contracts.ts';

export type PickerItem = { key: string; name: string; kind: number; detail?: string; container?: string; path?: string; depth: number; target: Target; marks: number[] };

const boundary = (text: string, index: number) => index === 0 || /[\s_\-./:$]/.test(text[index - 1]) || (/[A-Z]/.test(text[index]) && /[a-z0-9]/.test(text[index - 1]));
// The query's letters in order, case-insensitively. A run of letters, a word start and an early match score higher;
// the result marks the matched letters.
export function fuzzyMatch(query: string, text: string): { score: number; marks: number[] } | null {
  const search = query.replace(/\s+/g, '').toLowerCase(), lower = text.toLowerCase();
  if (!search) return { score: 0, marks: [] };
  const at = lower.indexOf(search);
  if (at >= 0) return { score: 1000 - at + (at === 0 ? 500 : boundary(text, at) ? 200 : 0) - (lower.length - search.length), marks: Array.from(search, (_, index) => at + index) };
  const marks: number[] = [];
  let score = 0, from = 0;
  for (const letter of search) {
    let index = -1;
    // Prefer the next word start that has the letter, then its next occurrence.
    for (let position = from; position < lower.length; position++) if (lower[position] === letter && boundary(text, position)) { index = position; break; }
    if (index < 0) index = lower.indexOf(letter, from);
    if (index < 0) return null;
    score += (boundary(text, index) ? 20 : 0) + (marks.length && index === marks.at(-1)! + 1 ? 10 : 0) - (index - from);
    marks.push(index); from = index + 1;
  }
  return { score, marks };
}

// A file's symbols in source order. Without a query they keep their depth; with one, each names its parent.
export function fileItems(symbols: OutlineSymbol[], path: string, query: string): PickerItem[] {
  const parents: OutlineSymbol[] = [];
  return symbols.flatMap((symbol, index) => {
    parents.length = Math.min(parents.length, symbol.depth);
    const container = parents.at(-1)?.name;
    parents[symbol.depth] = symbol;
    const match = fuzzyMatch(query, symbol.name);
    if (!match) return [];
    return [{ key: String(index), name: symbol.name, kind: symbol.kind, detail: symbol.detail, container: query.trim() ? container : undefined, depth: query.trim() ? 0 : symbol.depth, target: { path, range: symbol.selection }, marks: match.marks }];
  });
}

// Workspace matches keep the order the server ranked them in.
export function workspaceItems(matches: SymbolMatch[], query: string): PickerItem[] {
  return matches.map((match, index) => ({ key: String(index), name: match.name, kind: match.kind, container: match.container, path: match.path, depth: 0, target: { path: match.path, range: match.range }, marks: fuzzyMatch(query, match.name)?.marks ?? [] }));
}
