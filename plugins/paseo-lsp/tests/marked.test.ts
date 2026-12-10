import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lineSpan, markedLine, nodeAt, shownOf } from '../client/marked.ts';

// Just enough of an element for the attribute lookup: attributes, a parent and `closest` for one attribute selector.
type Fake = { parentElement: Fake | null; textContent: string; getAttribute(name: string): string | null; closest(selector: string): Fake | null };
function element(attributes: Record<string, string>, parent: Fake | null = null, text = ''): Fake {
  const node: Fake = {
    parentElement: parent, textContent: text, getAttribute: name => attributes[name] ?? null,
    closest(selector) { const name = selector.slice(1, -1); for (let at: Fake | null = node; at; at = at.parentElement) if (at.getAttribute(name) !== null) return at; return null; },
  };
  return node;
}
const read = (line: Fake, hostId = 'host') => { const found = markedLine(line as unknown as Element, hostId); return found && { workspaceId: found.workspaceId, path: found.path, line: found.line, text: found.text }; };

test('a marked line reads host, workspace and path from the closest element up to its root', () => {
  const root = element({ 'data-lsp-code': '1', 'data-lsp-host': 'host', 'data-lsp-workspace': 'ws' });
  const file = element({ 'data-lsp-path': 'src/greet.ts' }, root);
  assert.deepEqual(read(element({ 'data-lsp-line': '42' }, file, 'export function greet() {')), { workspaceId: 'ws', path: 'src/greet.ts', line: 41, text: 'export function greet() {' });
  assert.deepEqual(read(element({ 'data-lsp-line': '1', 'data-lsp-path': 'other.ts' }, file, 'x')), { workspaceId: 'ws', path: 'other.ts', line: 0, text: 'x' }, 'the closest element wins');
  const all = element({ 'data-lsp-code': '1', 'data-lsp-host': 'host', 'data-lsp-workspace': 'ws', 'data-lsp-path': 'a.py', 'data-lsp-line': '3' }, null, 'pass');
  assert.equal(read(all)?.line, 2, 'one element may carry everything');
  assert.equal(read(element({ 'data-lsp-line': '42' }, file), 'other-host'), undefined, 'lines of another host are ignored');
  for (const number of ['0', '01', '-1', '1.5', 'x', '']) assert.equal(read(element({ 'data-lsp-line': number }, file)), undefined, `line ${JSON.stringify(number)}`);
  for (const path of ['../secret.ts', 'src/../../x.ts', '/etc/passwd', 'C:\\x.ts', '\\\\server\\x.ts']) assert.equal(read(element({ 'data-lsp-line': '1', 'data-lsp-path': path }, root)), undefined, path);
});

test('a marked line needs a root of a known version and reads nothing above its root', () => {
  const outer = element({ 'data-lsp-host': 'host', 'data-lsp-workspace': 'ws' });
  assert.equal(read(element({ 'data-lsp-line': '1', 'data-lsp-path': 'a.ts' }, outer)), undefined, 'no root');
  assert.equal(read(element({ 'data-lsp-line': '1' }, element({ 'data-lsp-code': '1', 'data-lsp-path': 'a.ts' }, outer))), undefined, 'host and workspace above the root');
  const future = element({ 'data-lsp-code': '2', 'data-lsp-host': 'host', 'data-lsp-workspace': 'ws', 'data-lsp-path': 'a.ts' });
  assert.equal(read(element({ 'data-lsp-line': '1' }, future)), undefined, 'an unknown version');
  const nested = element({ 'data-lsp-code': '1', 'data-lsp-path': 'b.ts' }, element({ 'data-lsp-code': '1', 'data-lsp-host': 'host', 'data-lsp-workspace': 'ws' }));
  assert.equal(read(element({ 'data-lsp-line': '1' }, nested)), undefined, 'a line belongs to its closest root');
});

test('shown lines are sorted, once per line, without lines marked with different texts', () => {
  assert.deepEqual(shownOf([{ line: 4, text: 'kept' }, { line: 1, text: 'first' }, { line: 4, text: 'kept' }, { line: 2, text: 'old' }, { line: 2, text: 'new' }]), [{ line: 1, text: 'first' }, { line: 4, text: 'kept' }]);
  assert.equal(shownOf(Array.from({ length: 6000 }, (_, line) => ({ line, text: '' }))).length, 5000);
});

test('a range is cut to each line it covers, like the diff viewer marks it', () => {
  const range = (line: number, from: number, to: number, endLine = line) => ({ start: { line, character: from }, end: { line: endLine, character: to } });
  assert.deepEqual(lineSpan(range(1, 4, 9), 1, 20), { from: 4, to: 9 });
  assert.deepEqual(lineSpan(range(1, 4, 4), 1, 20), { from: 4, to: 5 }, 'an empty range marks one character');
  assert.deepEqual(lineSpan(range(1, 4, 2, 3), 1, 20), { from: 4, to: 20 });
  assert.deepEqual(lineSpan(range(1, 4, 2, 3), 2, 7), { from: 0, to: 7 });
  assert.deepEqual(lineSpan(range(1, 4, 2, 3), 3, 7), { from: 0, to: 2 });
  assert.equal(lineSpan(range(1, 4, 0, 3), 3, 7), undefined, 'a range that ends where a line starts marks none of it');
  assert.equal(lineSpan(range(1, 20, 20), 1, 20), undefined, 'past the end of the line');
  assert.deepEqual(lineSpan(range(1, 18, 40), 1, 20), { from: 18, to: 20 });
  assert.equal(lineSpan(range(1, 0, 3), 0, 20), undefined);
  assert.equal(lineSpan(range(1, 0, 3), 2, 20), undefined);
});

test('a character offset falls in the text node that holds it', () => {
  const pieces = [{ node: 'a', length: 3 }, { node: 'b', length: 2 }];
  assert.deepEqual(nodeAt(pieces, 1, true), { node: 'a', offset: 1 });
  assert.deepEqual(nodeAt(pieces, 3, true), { node: 'b', offset: 0 }, 'a start at a boundary takes the next node');
  assert.deepEqual(nodeAt(pieces, 3, false), { node: 'a', offset: 3 }, 'an end at a boundary takes the previous node');
  assert.deepEqual(nodeAt(pieces, 5, true), { node: 'b', offset: 2 });
  assert.equal(nodeAt(pieces, 6, false), undefined);
  assert.equal(nodeAt([], 0, true), undefined);
});
