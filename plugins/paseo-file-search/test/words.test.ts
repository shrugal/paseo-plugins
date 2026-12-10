import assert from "node:assert/strict";
import { test } from "node:test";
import { spotInModel, type DiffCell, type DiffModel } from "../client/diff";
import {
  isWord,
  stepFrom,
  targetAt,
  targetsInLines,
  targetsOf,
  wordAt,
  wordToSelect,
  type Target,
} from "../client/navigate";
import { createMatcher } from "../shared/matcher";
import { SearchSession, type SessionDeps } from "../client/session";
import { queryAt } from "../client/source";
import { selectionKey } from "../client/editor";
import { findOccurrences } from "../client/word-highlights";
import type { FileMatches, SearchEvent, SearchOptions } from "../shared/contract";

test("finds the word at the caret, also right after it", () => {
  const text = "  $this->getName(); // ok";
  assert.deepEqual(wordAt(text, 2), { from: 2, to: 7 }, "a PHP variable keeps its $");
  assert.deepEqual(wordAt(text, 11), { from: 9, to: 16 });
  assert.deepEqual(wordAt(text, 16), { from: 9, to: 16 }, "the caret just after the word");
  assert.equal(wordAt(text, 0), undefined);
  assert.equal(wordAt(text, 19), undefined);
  assert.deepEqual(wordAt("grüße", 3), { from: 0, to: 5 });
});

test("takes a selection as the query, else the word", () => {
  assert.equal(queryAt("a.b(c)", 0, "a.b"), "a.b");
  assert.equal(queryAt("a.b(c)", 0, "   "), undefined);
  assert.equal(queryAt("a.b(c)", 4), "c");
  assert.equal(queryAt("a  b", 2), undefined);
  assert.equal(isWord("$data"), true);
  assert.equal(isWord("a.b"), false);
});

const match = (line: number, text: string, ranges: [number, number][], offset = 0) => ({
  line,
  text,
  offset,
  length: offset + text.length,
  ranges,
});

const files: FileMatches[] = [
  {
    path: "a.ts",
    matches: [
      match(2, "foo(foo)", [
        [0, 3],
        [4, 7],
      ]),
      match(9, "foo", [[0, 3]], 4),
    ],
  },
  { path: "c.ts", matches: [match(1, "foo", [[0, 3]])] },
];

test("lists every occurrence with its columns in the whole line", () => {
  assert.deepEqual(targetsOf(files), [
    { path: "a.ts", line: 2, from: 0, to: 3 },
    { path: "a.ts", line: 2, from: 4, to: 7 },
    { path: "a.ts", line: 9, from: 4, to: 7 },
    { path: "c.ts", line: 1, from: 0, to: 3 },
  ]);
});

test("steps from the occurrence under the cursor, wrapping around", () => {
  const targets = targetsOf(files);
  assert.equal(stepFrom(targets, { path: "a.ts", line: 2, character: 5 }, null, 1), 2);
  assert.equal(stepFrom(targets, { path: "c.ts", line: 1, character: 0 }, null, 1), 0);
  assert.equal(stepFrom(targets, { path: "a.ts", line: 2, character: 1 }, null, -1), 3);
  assert.equal(targetAt(targets, { path: "a.ts", line: 9, character: 7 }), 2);
  assert.equal(targetAt(targets, { path: "a.ts", line: 9, character: 0 }), null);
});

test("counts from the current occurrence when the cursor moved to its line's start", () => {
  const targets = targetsOf(files);
  assert.equal(stepFrom(targets, { path: "a.ts", line: 9, character: 0 }, 2, 1), 3);
  assert.equal(stepFrom(targets, { path: "a.ts", line: 9, character: 0 }, 2, -1), 1);
});

test("takes the next or previous occurrence from a cursor that is on none", () => {
  const targets = targetsOf(files);
  assert.equal(stepFrom(targets, { path: "a.ts", line: 5, character: 0 }, null, 1), 2);
  assert.equal(stepFrom(targets, { path: "a.ts", line: 5, character: 0 }, null, -1), 1);
  assert.equal(
    stepFrom(targets, { path: "b.ts", line: 1, character: 0 }, null, 1),
    3,
    "a file without results",
  );
  assert.equal(stepFrom(targets, { path: "z.ts", line: 1, character: 0 }, null, 1), 0);
  assert.equal(stepFrom(targets, { path: "0.ts", line: 1, character: 0 }, null, -1), 3);
  assert.equal(stepFrom([] as Target[], { path: "a", line: 1, character: 0 }, null, 1), null);
});

test("steps through one file's occurrences and starts over at either end", () => {
  const matcher = createMatcher({
    query: "foo",
    caseSensitive: true,
    wholeWord: true,
    regex: false,
    include: "",
    exclude: "",
  });
  const targets = targetsInLines("a.ts", ["foo foo", "food", "x foo"], matcher);
  assert.deepEqual(targets, [
    { path: "a.ts", line: 1, from: 0, to: 3 },
    { path: "a.ts", line: 1, from: 4, to: 7 },
    { path: "a.ts", line: 3, from: 2, to: 5 },
  ]);
  assert.equal(stepFrom(targets, { path: "a.ts", line: 1, character: 5 }, null, 1), 2);
  assert.equal(stepFrom(targets, { path: "a.ts", line: 3, character: 3 }, null, 1), 0, "back to the first");
  assert.equal(stepFrom(targets, { path: "a.ts", line: 1, character: 1 }, null, -1), 2, "back to the last");
  assert.equal(stepFrom(targets, { path: "a.ts", line: 2, character: 0 }, null, 1), 2, "from between them");
});

const cell = (content: string, newLine: number | null, widths = 10): DiffCell => ({
  type: "line",
  content,
  reviewTarget: { newLineNumber: newLine },
  fragments: [
    {
      start: 0,
      end: content.length,
      top: 0,
      graphemes: [...content].map((_, index) => ({ start: index, end: index + 1, width: widths })),
    },
  ],
});

const model: DiffModel = {
  files: [{ path: "src/a.ts", top: 0, bottom: 200, bodyTop: 40, rowStart: 0, rowEnd: 2, gutterWidth: 50 }],
  rows: [
    { kind: "line", top: 40, height: 20, reviewHeight: 0, cells: [cell("const foo = 1;", 7)] },
    { kind: "line", top: 60, height: 20, reviewHeight: 0, cells: [cell("old line", null)] },
  ],
  lineHeight: 20,
  viewportWidth: 800,
};

test("maps a click in the diff to a line and column", () => {
  // The code starts after the 50 px gutter and an 8 px inset; each character is 10 px wide.
  assert.deepEqual(spotInModel(model, new Map(), 58 + 65, 45), {
    path: "src/a.ts",
    line: 7,
    text: "const foo = 1;",
    character: 6,
  });
  assert.equal(
    spotInModel(model, new Map([["src/a.ts", 30]]), 58 + 35, 45)?.character,
    6,
    "scrolled sideways",
  );
  assert.equal(spotInModel(model, new Map(), 58 + 5, 65)?.line, null, "a removed line has no new line");
  assert.equal(spotInModel(model, new Map(), 20, 45), undefined, "the gutter");
  assert.equal(spotInModel(model, new Map(), 100, 10), undefined, "the file header");
  assert.equal(spotInModel(model, new Map(), 58 + 500, 45)?.character, 14, "past the line's end");
});

function fakeSession() {
  const subscriptions: {
    input: SearchOptions & { run: number };
    emit: (event: SearchEvent) => void;
    released: boolean;
  }[] = [];
  const deps: SessionDeps = {
    workspaceId: "w",
    subscribe(input, onEvent) {
      const entry = { input, emit: onEvent, released: false };
      subscriptions.push(entry);
      return () => {
        entry.released = true;
      };
    },
    fetchTokens: async () => ({ palette: [], lines: [] }),
    scheme: () => "dark",
  };
  return { session: new SearchSession(deps), subscriptions };
}

const options = (query: string): SearchOptions => ({
  query,
  caseSensitive: true,
  wholeWord: true,
  regex: false,
  include: "",
  exclude: "",
});

test("runs one search at a time and keeps the same one running", () => {
  const { session, subscriptions } = fakeSession();
  session.search(options("foo"), "panel");
  session.search(options("foo"), "panel");
  assert.equal(subscriptions.length, 1);
  session.search(options("foo"), "panel", { force: true });
  session.search(options("bar"), "word");
  assert.equal(subscriptions.length, 3);
  assert.deepEqual(
    subscriptions.map((entry) => entry.released),
    [true, true, false],
  );
  assert.equal(session.getState().origin, "word");
  session.clear();
  assert.equal(subscriptions[2]!.released, true);
  assert.equal(session.getState().options, null);
});

test("ignores events of a replaced search and marks the occurrence a word search started on", () => {
  const { session, subscriptions } = fakeSession();
  session.search(options("old"), "panel");
  session.search(options("foo"), "word", { anchor: { path: "a.ts", line: 9, character: 5 } });
  subscriptions[0]!.emit({ type: "files", files });
  assert.deepEqual(session.getState().results, { status: "searching", files: [] });
  subscriptions[1]!.emit({ type: "start" });
  subscriptions[1]!.emit({ type: "files", files });
  assert.equal(session.getState().current, 2);
  subscriptions[1]!.emit({ type: "done", truncated: false, ms: 5 });
  assert.equal(session.getState().results?.status, "done");
  assert.equal(session.targets().length, 4);
  session.setCurrent(3);
  assert.equal(session.getState().current, 3);
});

test("finds a word's occurrences as document positions", () => {
  const view = { state: { sliceDoc: () => "foo bar\nfood foo\n  foo" } } as unknown as Parameters<
    typeof findOccurrences
  >[0];
  const options = {
    query: "foo",
    caseSensitive: true,
    wholeWord: true,
    regex: false,
    include: "",
    exclude: "",
  };
  assert.deepEqual(findOccurrences(view, options), [
    { from: 0, to: 3 },
    { from: 13, to: 16 },
    { from: 19, to: 22 },
  ]);
});

test("keys a selection by file, line and columns, and not one across lines", () => {
  const doc = ["const a = 1;", "a + 1"];
  const lineAt = (position: number) => {
    const number = position <= doc[0]!.length ? 1 : 2;
    const from = number === 1 ? 0 : doc[0]!.length + 1;
    return { from, to: from + doc[number - 1]!.length, text: doc[number - 1]!, number };
  };
  const view = (from: number, to: number) =>
    ({ state: { doc: { lineAt }, selection: { main: { from, to, head: to } } } }) as unknown as Parameters<
      typeof selectionKey
    >[1];
  assert.equal(selectionKey("a.ts", view(6, 7)), "a.ts:1:6:7");
  assert.equal(selectionKey("a.ts", view(13, 14)), "a.ts:2:0:1");
  assert.equal(selectionKey("a.ts", view(6, 14)), null);
});

test("grows a selection inside one word to the word, and keeps any other selection", () => {
  const text = "  this.getName(); // ok";
  assert.deepEqual(wordToSelect(text, 10, ""), { from: 7, to: 14 }, "the caret's word");
  assert.deepEqual(wordToSelect(text, 10, "Na"), { from: 7, to: 14 }, "part of a word");
  assert.deepEqual(wordToSelect(text, 7, "getName"), { from: 7, to: 14 }, "the whole word");
  assert.equal(wordToSelect(text, 2, "this.get"), undefined, "across words");
  assert.equal(wordToSelect(text, 13, "e("), undefined, "past the word's end");
  assert.equal(wordToSelect(text, 0, ""), undefined, "no word at the caret");
});
