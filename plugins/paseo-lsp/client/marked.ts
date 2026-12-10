import type { ShownLine, Target } from '../shared/contracts.ts';

// Code that another plugin shows and marks for this one with data-lsp-* attributes; OVERVIEW.md, "Code in other
// plugins", is the contract. A root carries the version, each line element its 1-based number, and host, workspace and
// path come from the line or the closest element above it, up to its root. These functions only read that markup.
export const MARKED_ROOT = '[data-lsp-code]';
const LINE = '[data-lsp-line]', VERSION = '1', MAX_SHOWN = 5000;
type Node0 = { getAttribute(name: string): string | null; parentElement: Node0 | null };
export type MarkedLine = { element: HTMLElement; root: HTMLElement; workspaceId: string; path: string; line: number; text: string };
// `character` counts UTF-16 units from the line's start; `over` is false when the point is not on a character.
export type MarkedPoint = MarkedLine & { character: number; over: boolean };
export type MarkedFile = { root: HTMLElement; workspaceId: string; path: string; lines: MarkedLine[] };

export function markedAttribute(element: Node0, root: Node0, name: string) {
  for (let node: Node0 | null = element; node; node = node.parentElement) {
    const value = node.getAttribute(`data-lsp-${name}`);
    if (value !== null) return value;
    if (node === root) return;
  }
}
function validPath(path: string) { return !/^([/\\]|[A-Za-z]:)/.test(path) && !path.split(/[/\\]/).includes('..'); }
export function markedLine(element: Element, hostId: string): MarkedLine | undefined {
  const root = element.closest(MARKED_ROOT);
  if (!root || root.getAttribute('data-lsp-code') !== VERSION) return;
  const read = (name: string) => markedAttribute(element, root, name);
  const number = read('line'), workspaceId = read('workspace'), path = read('path');
  if (read('host') !== hostId || !workspaceId || !path || !validPath(path) || !number || !/^[1-9]\d{0,8}$/.test(number)) return;
  return { element: element as HTMLElement, root: root as HTMLElement, workspaceId, path, line: Number(number) - 1, text: element.textContent ?? '' };
}
export function markedAt(hostId: string, target: EventTarget | null) {
  const element = target instanceof Element ? target.closest(LINE) : null;
  return element ? markedLine(element, hostId) : undefined;
}
// The root around an element and the workspace it names there, for keys pressed inside marked code.
export function markedScope(hostId: string, target: EventTarget | null) {
  const root = target instanceof Element ? target.closest(MARKED_ROOT) : null;
  if (!root || root.getAttribute('data-lsp-code') !== VERSION || markedAttribute(target as Element, root, 'host') !== hostId) return;
  return { root: root as HTMLElement, workspaceId: markedAttribute(target as Element, root, 'workspace') };
}
// The marked lines of one file in a root, as they are on the page now.
export function markedLines(root: HTMLElement, hostId: string, workspaceId: string, path: string) {
  const lines: MarkedLine[] = [];
  for (const element of root.querySelectorAll(LINE)) {
    const line = markedLine(element, hostId);
    if (line && line.root === root && line.workspaceId === workspaceId && line.path === path) lines.push(line);
  }
  return lines;
}
function onScreen(element: Element) {
  const box = element.getBoundingClientRect();
  return box.height > 0 && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth;
}
// The marked files of a host with a line on screen, one per root, workspace and path.
export function markedFiles(hostId: string) {
  const files: MarkedFile[] = [];
  for (const root of document.querySelectorAll<HTMLElement>(MARKED_ROOT)) {
    if (root.getAttribute('data-lsp-code') !== VERSION || !onScreen(root)) continue;
    const byFile = new Map<string, MarkedFile>();
    for (const element of root.querySelectorAll(LINE)) {
      const line = markedLine(element, hostId);
      if (!line || line.root !== root) continue;
      const key = `${line.workspaceId}\n${line.path}`;
      let file = byFile.get(key);
      if (!file) { file = { root, workspaceId: line.workspaceId, path: line.path, lines: [] }; byFile.set(key, file); }
      file.lines.push(line);
    }
    for (const file of byFile.values()) if (file.lines.some(line => onScreen(line.element))) files.push(file);
  }
  return files;
}
// What the server compares with the file. A line marked twice with different text cannot match, so it is left out.
export function shownOf(lines: { line: number; text: string }[]): ShownLine[] {
  const texts = new Map<number, string | null>();
  for (const { line, text } of lines) texts.set(line, texts.has(line) && texts.get(line) !== text ? null : text);
  return [...texts].filter((entry): entry is [number, string] => entry[1] !== null).sort((a, b) => a[0] - b[0]).slice(0, MAX_SHOWN).map(([line, text]) => ({ line, text }));
}
// The characters of a range on one line, cut to the line like the diff viewer's marks.
export function lineSpan(range: Target['range'], line: number, length: number) {
  if (line < range.start.line || line > range.end.line) return;
  const from = line === range.start.line ? range.start.character : 0;
  const to = line === range.end.line ? Math.max(range.end.character, line === range.start.line ? from + 1 : 0) : length;
  const start = Math.min(from, length), end = Math.min(to, length);
  return start < end ? { from: start, to: end } : undefined;
}
// Where a character offset falls among a line's text nodes. At a boundary between two nodes a start takes the next
// one and an end the previous one, so a range does not begin with an empty box.
export function nodeAt<T>(pieces: { node: T; length: number }[], character: number, start: boolean) {
  let rest = character;
  for (const [index, piece] of pieces.entries()) {
    if (rest < piece.length || (rest === piece.length && (!start || index === pieces.length - 1))) return { node: piece.node, offset: rest };
    rest -= piece.length;
  }
}
function textPieces(element: Node) {
  const pieces: { node: Text; length: number }[] = [], walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) pieces.push({ node: node as Text, length: (node as Text).data.length });
  return pieces;
}
export function textRange(element: Node, from: number, to: number) {
  const pieces = textPieces(element), start = nodeAt(pieces, from, true), end = nodeAt(pieces, to, false);
  if (!start || !end) return;
  const range = document.createRange(); range.setStart(start.node, start.offset); range.setEnd(end.node, end.offset);
  return range;
}
type CaretDocument = Document & { caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null; caretRangeFromPoint?(x: number, y: number): Range | null };
function caretAt(x: number, y: number) {
  const page = document as CaretDocument, position = page.caretPositionFromPoint?.(x, y);
  if (position) return { node: position.offsetNode, offset: position.offset };
  const range = page.caretRangeFromPoint?.(x, y);
  return range ? { node: range.startContainer, offset: range.startOffset } : undefined;
}
// The character under a point. The browser's caret falls between characters, before or after the one under the
// pointer, so both are checked against the pointer, as the editor requires the pointer to be over the text itself.
export function markedPoint(line: MarkedLine, x: number, y: number): MarkedPoint | undefined {
  const caret = caretAt(x, y);
  if (!caret || !line.element.contains(caret.node)) return;
  const before = document.createRange(); before.setStart(line.element, 0); before.setEnd(caret.node, caret.offset);
  const offset = before.toString().length;
  for (const character of [offset, offset - 1]) {
    if (character < 0 || character >= line.text.length) continue;
    const boxes = textRange(line.element, character, character + 1)?.getClientRects() ?? [];
    if ([...boxes].some(box => x >= box.left && x < box.right && y >= box.top && y < box.bottom)) return { ...line, character, over: true };
  }
  return { ...line, character: Math.min(offset, line.text.length), over: false };
}
