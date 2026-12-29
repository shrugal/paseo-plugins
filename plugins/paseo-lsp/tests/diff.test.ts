import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { diffPoint, diffSpot, foldedOver, newLine, rangeBoxes, shownLines, visibleFiles, wordAt, type DiffCell, type DiffModel, type DiffRow, type DiffSurface } from '../client/diff-layout.ts';
import { Languages, matchingLines } from '../server/languages.ts';

// Paseo's diff model as the live app builds it: a 30 px file header, 18 px rows, 7.2 px per character.
const WIDTH = 7.2, LINE = 18;
function cell(type: string, content: string, newLineNumber: number | null, wrap = Infinity): DiffCell {
  const fragments = [];
  for (let start = 0, index = 0; start < content.length || index === 0; start += wrap, index++) {
    const end = Math.min(content.length, start + wrap);
    fragments.push({ start, end, top: index * LINE, graphemes: [...content.slice(start, end)].map((_, offset) => ({ start: start + offset, end: start + offset + 1, width: WIDTH })) });
  }
  return { type, content, reviewTarget: type === 'header' ? null : { newLineNumber }, fragments };
}
function surface(cells: (DiffCell | null)[][], options: { offset?: number; viewportWidth?: number; scrollTop?: number } = {}): DiffSurface {
  let top = 30;
  const rows: DiffRow[] = cells.map(row => { const height = Math.max(...row.map(item => item?.fragments.length ?? 1)) * LINE; const value = { kind: 'line', top, height, reviewHeight: 0, cells: row }; top += height; return value; });
  const model: DiffModel = { files: [{ path: 'a.ts', top: 0, bottom: top, bodyTop: 30, rowStart: 0, rowEnd: rows.length, gutterWidth: 36, isCollapsed: false }], rows, lineHeight: LINE, viewportWidth: options.viewportWidth ?? 640 };
  const root = { getBoundingClientRect: () => ({ left: 100, top: 50 }) } as unknown as HTMLElement;
  const scroll = { scrollTop: options.scrollTop ?? 0, clientHeight: 400 } as unknown as HTMLElement;
  return { root, scroll, content: {} as HTMLElement, pane: {} as DiffSurface['pane'], model, offsets: new Map([['a.ts', options.offset ?? 0]]) };
}
// Screen coordinates of a character of a row, as the diff draws it.
const at = (row: number, character: number, cellIndex = 0, cellWidth = 640) => ({ x: 100 + cellIndex * cellWidth + 36 + 8 + character * WIDTH + 1, y: 50 + 30 + row * LINE + 1 });

test('a point on the diff maps to the new line and UTF-16 character under it', () => {
  const unified = surface([[cell('header', '@@ -1,2 +1,3 @@', null)], [cell('remove', 'const old = 1;', null)], [cell('add', 'const value = 2;', 2)], [cell('context', 'value;', 3)]]);
  const point = (row: number, character: number) => { const { x, y } = at(row, character); const found = diffPoint(unified, x, y); return found && { line: found.line, character: found.character, over: found.over }; };
  assert.deepEqual(point(2, 6), { line: 1, character: 6, over: true });
  assert.deepEqual(point(3, 0), { line: 2, character: 0, over: true });
  assert.deepEqual(point(3, 20), { line: 2, character: 6, over: false });
  assert.equal(point(1, 2), undefined, 'removed lines have no new line');
  assert.equal(point(0, 2), undefined, 'hunk headers are not code');
  assert.equal(diffPoint(unified, 100 + 20, at(2, 0).y), undefined, 'the gutter is not code');
  assert.equal(diffPoint(unified, at(2, 0).x, 50 + 10), undefined, 'the file header is not code');
  const scrolled = surface([[cell('add', 'x'.repeat(200), 1)]], { offset: 700 });
  assert.equal(diffPoint(scrolled, at(0, 10).x, at(0, 0).y)?.character, 107, 'horizontal scroll shifts the character');
  // Side by side, the left cell of a context line shows the same text as its new line.
  const split = surface([[cell('context', 'same', 4), cell('context', 'same', 4)], [cell('remove', 'gone', null), cell('add', 'new', 5)]]);
  assert.equal(diffPoint(split, at(0, 1, 0, 320).x, at(0, 1).y)?.line, 3);
  assert.equal(diffPoint(split, at(1, 1, 1, 320).x, at(1, 1).y)?.line, 4);
  assert.equal(diffPoint(split, at(1, 1, 0, 320).x, at(1, 1).y), undefined);
});

test('the shown lines of a file are its new-side lines with their text', () => {
  const { model } = surface([[cell('header', '@@ -1 +1,2 @@', null)], [cell('remove', 'old', null)], [cell('add', 'new', 1)], [cell('context', 'kept', 2), cell('context', 'kept', 2)]]);
  assert.deepEqual(shownLines(model, 'a.ts'), [{ line: 0, text: 'new' }, { line: 1, text: 'kept' }]);
  assert.deepEqual(shownLines(model, 'other.ts'), []);
  assert.equal(newLine(cell('add', 'x', 0)), undefined);
});

test('range boxes follow wrapping and horizontal scroll and stop at the gutter and the edge', () => {
  const long = `export const longLine = '${'x'.repeat(150)}' + unknownTail;`, tail = long.indexOf('unknownTail');
  const range = (line: number, from: number, to: number, endLine = line) => ({ range: { start: { line, character: from }, end: { line: endLine, character: to } }, value: line });
  const boxes = (target: DiffSurface, ...items: ReturnType<typeof range>[]) => rangeBoxes(target, 'a.ts', items).map(({ box }) => ({ left: Math.round(box.left * 10) / 10, top: box.top, width: Math.round(box.width * 10) / 10 }));
  assert.deepEqual(boxes(surface([[cell('add', long, 1)]]), range(0, tail, tail + 11)), [], 'a range past the right edge is not drawn');
  assert.deepEqual(boxes(surface([[cell('add', long, 1)]], { offset: 700 }), range(0, tail, tail + 11)), [{ left: 632.8, top: 30, width: 7.2 }]);
  assert.deepEqual(boxes(surface([[cell('add', long, 1)]], { offset: 900 }), range(0, tail, tail + 11)), [{ left: 432.8, top: 30, width: 79.2 }]);
  assert.deepEqual(boxes(surface([[cell('add', long, 1)]], { offset: 900 }), range(0, 0, 6)), [], 'a range scrolled under the gutter is cut off');
  assert.deepEqual(boxes(surface([[cell('add', 'abcdefghij', 1, 4)]]), range(0, 2, 6)), [{ left: 58.4, top: 30, width: 14.4 }, { left: 44, top: 48, width: 14.4 }]);
  assert.deepEqual(boxes(surface([[cell('add', 'first', 1)], [cell('add', 'second', 2)]]), range(0, 3, 2, 1)), [{ left: 65.6, top: 30, width: 14.4 }, { left: 44, top: 48, width: 14.4 }]);
  assert.deepEqual(boxes(surface([[cell('add', 'abc', 1)]]), range(0, 1, 1)), [{ left: 51.2, top: 30, width: 7.2 }], 'an empty range marks one character');
  assert.deepEqual(boxes(surface([[cell('remove', 'abc', null)]]), range(0, 0, 3)), []);
});

test('a jump target is found on the new side, or in a collapsed file whose hunks cover it', () => {
  const target = (line: number, character: number, path = 'a.ts') => ({ path, range: { start: { line, character }, end: { line, character: character + 4 } } });
  const { model } = surface([[cell('remove', 'const old = 1;', null)], [cell('add', 'const name = 2;', 7)], [cell('context', 'use(name);', 8)]]);
  const spot = diffSpot(model, target(6, 6), 'name');
  assert.deepEqual(spot && [spot.cell.content, spot.top, Math.round(spot.left!)], ['const name = 2;', 30 + LINE, Math.round(6 * WIDTH)]);
  assert.equal(diffSpot(model, target(6, 0), 'name'), undefined, 'the line must have the symbol at the target');
  assert.equal(diffSpot(model, target(6, 40)), undefined, 'the target is past the end of the line');
  assert.equal(diffSpot(model, target(20, 0)), undefined);
  assert.equal(diffSpot(model, target(6, 6, 'b.ts')), undefined);
  const wrapped = diffSpot(surface([[cell('add', 'abcdefghij', 1, 4)]]).model, target(0, 5));
  assert.deepEqual(wrapped && [wrapped.top, Math.round(wrapped.left!)], [30 + LINE, Math.round(WIDTH)]);
  const split = diffSpot(surface([[cell('context', 'same', 4), cell('context', 'same', 4)]]).model, target(3, 0));
  assert.equal(split?.width, 320 - 36 - 8);
  // Paseo leaves rows far from the viewport unmeasured.
  assert.equal(diffSpot(surface([[{ ...cell('add', 'name', 1), fragments: [] }]]).model, target(0, 0))?.left, undefined);
  const folded = { ...model.files[0], isCollapsed: true, file: { hunks: [{ newStart: 7, newCount: 2 }] } };
  assert.deepEqual([5, 6, 7, 8].map(line => foldedOver(folded, line)), [false, true, true, false]);
  assert.equal(diffSpot({ ...model, files: [folded] }, target(6, 6)), undefined);
});

test('visible files and words', () => {
  const target = surface([[cell('add', 'a', 1)]], { scrollTop: 0 });
  assert.equal(visibleFiles(target).length, 1);
  assert.equal(visibleFiles(surface([[cell('add', 'a', 1)]], { scrollTop: 500 })).length, 0);
  assert.deepEqual(wordAt('call(value_1);', 7), { from: 5, to: 12 });
  assert.equal(wordAt('call(value);', 4), undefined);
});

test('the server reads diff files from disk and keeps only positions and diagnostics on matching lines', { timeout: 30_000 }, async () => {
  assert.deepEqual([...matchingLines('a\r\nb\nc', [{ line: 0, text: 'a' }, { line: 1, text: 'x' }, { line: 5, text: '' }])], [0]);
  const root = await mkdtemp(join(tmpdir(), 'paseo-diff-'));
  const trace = join(root, 'trace');
  const diagnostic = (line: number) => ({ range: { start: { line, character: 0 }, end: { line, character: 1 } }, message: `line ${line}`, severity: 1 });
  const languages = new Languages();
  try {
    await mkdir(join(root, '.paseo'));
    await writeFile(join(root, '.paseo/lsp.json'), JSON.stringify({ servers: { test: { command: process.execPath, args: [fileURLToPath(new URL('./recording-server.mjs', import.meta.url)), trace], languages: { py: 'python' }, initializationOptions: { pull: true, diagnostics: [0, 1, 2].map(diagnostic), highlights: [0, 1, 2].map(line => ({ range: diagnostic(line).range })) } } } }));
    await writeFile(join(root, 'main.py'), 'a = 1\nb = 2\nc = 3\n');
    const shown = [{ line: 0, text: 'a = 1' }, { line: 1, text: 'b = changed' }];
    const inspected = await languages.inspect(root, 'diff', 'main.py', [], { line: 0, character: 0 }, 'diagnostics', { disk: ['main.py', 'missing.py'], shown });
    assert.deepEqual(inspected.diagnostics.map(item => item.message), ['line 0']);
    const uses = await languages.inspect(root, 'diff', 'main.py', [], { line: 0, character: 0 }, 'highlights', { disk: ['main.py'], shown });
    assert.deepEqual(uses.highlights?.map(item => item.start.line), [0], 'uses on lines that differ from the file are left out');
    assert.equal((await languages.lookup(root, 'diff', 'main.py', [], { line: 0, character: 1 }, 'definition', undefined, { disk: ['main.py'], shown })).targets[0].path, 'main.py');
    await assert.rejects(languages.lookup(root, 'diff', 'main.py', [], { line: 1, character: 1 }, 'definition', undefined, { disk: ['main.py'], shown }), /differs from the file/);
    await assert.rejects(languages.lookup(root, 'diff', 'main.py', [], { line: 0, character: 1 }, 'definition'), /Active editor buffer was not supplied/);
    await assert.rejects(languages.inspect(root, 'diff', 'src/added.py', [], { line: 0, character: 0 }, 'diagnostics', { disk: ['src/added.py'], shown: [{ line: 0, text: 'x = 1' }] }), /"src\/added.py" is not in this workspace's checkout/);
    // An editor's buffer wins over the file on disk.
    const buffered = await languages.inspect(root, 'diff', 'main.py', [{ path: 'main.py', text: 'x = 0\nb = changed\n' }], { line: 0, character: 0 }, 'diagnostics', { disk: ['main.py'], shown });
    assert.deepEqual(buffered.diagnostics.map(item => item.message), ['line 1']);
    const opened = (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line)).filter(event => event.event === 'query').at(-1);
    assert.deepEqual(opened.documents, [pathToFileURL(join(root, 'main.py')).href]);
  } finally { await languages.dispose(); await rm(root, { recursive: true, force: true }); }
});
