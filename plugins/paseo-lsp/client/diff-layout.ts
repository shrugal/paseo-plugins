import type { Pane } from './pane.ts';
import type { ShownLine, Target } from '../shared/contracts.ts';

// Paseo's diff viewer paints its text on a canvas. Its layout lives in refs of the component that renders it: a model
// of files, rows and cells, and the horizontal scroll of each file. These functions only read that layout.
type Range = Target['range'];
type Grapheme = { start: number; end: number; width: number };
export type DiffCell = { type: string; content: string; reviewTarget: { newLineNumber?: number | null } | null; fragments: { start: number; end: number; top: number; graphemes: Grapheme[] }[] };
export type DiffRow = { kind: string; top: number; height: number; reviewHeight: number; cells: (DiffCell | null)[] };
export type DiffFile = { path: string; top: number; bottom: number; bodyTop: number; rowStart: number; rowEnd: number; gutterWidth: number; isCollapsed?: boolean; file?: { hunks: { newStart: number; newCount: number }[] } };
export type DiffModel = { files: DiffFile[]; rows: DiffRow[]; lineHeight: number; viewportWidth: number };
export type DiffSurface = { root: HTMLElement; scroll: HTMLElement; content: HTMLElement; pane: Pane; model: DiffModel; offsets: Map<string, number>; working?: boolean; toggle?(path: string): void };
// A character on a line of the new side, counted from zero in UTF-16 units as LSP counts it. `over` is false past the
// end of the line.
export type DiffPoint = { surface: DiffSurface; file: DiffFile; cell: DiffCell; path: string; line: number; character: number; over: boolean };
export type Box = { left: number; top: number; width: number; height: number };

// shortcut: Paseo leaves this many pixels between the line-number gutter and the code; update if its drawing changes.
const CODE_INSET = 8;
// Context lines show the same text on both sides, so either cell of one maps to its new line.
export function newLine(cell: DiffCell) {
  const line = cell.type === 'header' ? undefined : cell.reviewTarget?.newLineNumber;
  return typeof line === 'number' && line > 0 ? line - 1 : undefined;
}
// The new-side character under a point on the screen, found like the diff's own hit test.
export function diffPoint(surface: DiffSurface, x: number, y: number): DiffPoint | undefined {
  const { model } = surface, box = surface.root.getBoundingClientRect();
  const left = x - box.left, top = y - box.top + surface.scroll.scrollTop;
  const file = model.files.find(file => file.top <= top && top < file.bottom);
  if (!file || file.isCollapsed || top < file.bodyTop) return;
  const row = model.rows.slice(file.rowStart, file.rowEnd).find(row => row.top <= top && top < row.top + row.height);
  if (!row || row.kind !== 'line' || !row.cells.length || top >= row.top + row.height - row.reviewHeight) return;
  const width = model.viewportWidth / row.cells.length, index = Math.min(row.cells.length - 1, Math.max(0, Math.floor(left / width)));
  const cell = row.cells[index], line = cell ? newLine(cell) : undefined;
  const fragment = cell?.fragments[Math.min(cell.fragments.length - 1, Math.max(0, Math.floor((top - row.top) / model.lineHeight)))];
  let offset = left - index * width - file.gutterWidth - CODE_INSET + (surface.offsets.get(file.path) ?? 0);
  if (!cell || line === undefined || !fragment || offset < 0) return;
  for (const grapheme of fragment.graphemes) {
    if (offset < grapheme.width) return { surface, file, cell, path: file.path, line, character: grapheme.start, over: true };
    offset -= grapheme.width;
  }
  return { surface, file, cell, path: file.path, line, character: fragment.end, over: false };
}
// Whether a collapsed file would show a line once it is expanded.
export function foldedOver(file: DiffFile, line: number) {
  return !!file.isCollapsed && !!file.file?.hunks.some(hunk => hunk.newStart <= line + 1 && line + 1 < hunk.newStart + hunk.newCount);
}
// Where the new side shows a target, side by side in the right column. With a symbol, the line must have it at the
// target, since a diff can lag behind the file. `left` is the target's distance from the start of the code.
export function diffSpot(model: DiffModel, target: Target, symbol = '') {
  const file = model.files.find(file => file.path === target.path), { line, character } = target.range.start;
  if (!file || file.isCollapsed) return;
  for (const row of model.rows.slice(file.rowStart, file.rowEnd)) {
    if (row.kind !== 'line') continue;
    const cell = row.cells.filter(cell => cell && newLine(cell) === line).at(-1);
    if (!cell) continue;
    if (character > cell.content.length || !cell.content.startsWith(symbol, character)) return;
    // Paseo measures a row's characters only once it is near the viewport.
    const fragment = cell.fragments.find(fragment => character < fragment.end) ?? cell.fragments.at(-1);
    const left = fragment?.graphemes.filter(grapheme => grapheme.end <= character).reduce((sum, grapheme) => sum + grapheme.width, 0);
    return { file, cell, line, character, top: row.top + (fragment?.top ?? 0), left, width: model.viewportWidth / row.cells.length - file.gutterWidth - CODE_INSET };
  }
}
// The lines of a file's new side that the diff shows, for the server to compare with the file.
export function shownLines(model: DiffModel, path: string): ShownLine[] {
  const lines = new Map<number, string>(), file = model.files.find(file => file.path === path);
  if (file) for (const row of model.rows.slice(file.rowStart, file.rowEnd)) for (const cell of row.cells ?? []) {
    const line = cell ? newLine(cell) : undefined;
    if (cell && line !== undefined && !lines.has(line)) lines.set(line, cell.content);
  }
  return [...lines].slice(0, 5000).map(([line, text]) => ({ line, text }));
}
// The files of a diff that are at least partly on screen and not collapsed.
export function visibleFiles(surface: DiffSurface) {
  const top = surface.scroll.scrollTop, bottom = top + surface.scroll.clientHeight;
  return surface.model.files.filter(file => !file.isCollapsed && file.bottom > top && file.top < bottom && file.rowEnd > file.rowStart);
}
export function wordAt(text: string, character: number) {
  const word = /[\p{L}\p{N}_$]/u;
  if (!word.test(text[character] ?? '')) return;
  let from = character, to = character + 1;
  while (from > 0 && word.test(text[from - 1])) from--;
  while (to < text.length && word.test(text[to])) to++;
  return { from, to };
}
// Boxes around LSP ranges on a file's new side, in the coordinates of the diff's scrolling content. Each wrapped
// fragment and each side that shows a line gets its own box; parts scrolled under the gutter are cut off.
export function rangeBoxes<T>(surface: DiffSurface, path: string, ranges: { range: Range; value: T }[]) {
  const { model } = surface, file = model.files.find(file => file.path === path), boxes: { box: Box; value: T }[] = [];
  if (!file || file.isCollapsed || !ranges.length) return boxes;
  const rows = model.rows.slice(file.rowStart, file.rowEnd).filter(row => row.kind === 'line'), lines = new Set<number>();
  for (const row of rows) for (const cell of row.cells) { const line = cell ? newLine(cell) : undefined; if (line !== undefined) lines.add(line); }
  const byLine = new Map<number, { range: Range; value: T }[]>();
  for (const item of ranges) for (let line = item.range.start.line; line <= item.range.end.line; line++) if (lines.has(line)) byLine.set(line, [...byLine.get(line) ?? [], item]);
  const shift = surface.offsets.get(path) ?? 0;
  for (const row of rows) {
    const width = model.viewportWidth / row.cells.length;
    row.cells.forEach((cell, index) => {
      const line = cell ? newLine(cell) : undefined, items = line === undefined ? undefined : byLine.get(line);
      if (!cell || line === undefined || !items) return;
      const start = index * width + file.gutterWidth + CODE_INSET, end = (index + 1) * width;
      for (const { range, value } of items) {
        // A range that starts and ends at one character still marks that character.
        const from = line === range.start.line ? range.start.character : 0;
        const to = line === range.end.line ? Math.max(range.end.character, line === range.start.line ? from + 1 : 0) : Infinity;
        for (const fragment of cell.fragments) {
          let x = start - shift, left: number | undefined, right = 0;
          for (const grapheme of fragment.graphemes) {
            if (grapheme.end > from && grapheme.start < to) { left ??= x; right = x + grapheme.width; }
            x += grapheme.width;
          }
          if (left === undefined) continue;
          const clipped = Math.max(left, start), visible = Math.min(right, end) - clipped;
          if (visible > 0) boxes.push({ box: { left: clipped, top: row.top + fragment.top, width: visible, height: model.lineHeight }, value });
        }
      }
    });
  }
  return boxes;
}
