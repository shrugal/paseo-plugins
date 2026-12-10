import assert from "node:assert/strict";
import { test } from "node:test";
import type { SearchOptions } from "../shared/contract";
import { MAX_SHOWN, showLine } from "../server/match";
import { createMatcher } from "../shared/matcher";

const options = (query: string, flags: Partial<SearchOptions> = {}): SearchOptions => ({
  query,
  caseSensitive: false,
  wholeWord: false,
  regex: false,
  include: "",
  exclude: "",
  ...flags,
});

test("finds every literal match, ignoring case unless asked", () => {
  assert.deepEqual(createMatcher(options("foo"))("Foo foo(foo)"), [
    [0, 3],
    [4, 7],
    [8, 11],
  ]);
  assert.deepEqual(createMatcher(options("foo", { caseSensitive: true }))("Foo foo"), [[4, 7]]);
});

test("takes regex characters literally outside regex mode", () => {
  assert.deepEqual(createMatcher(options("a.b("))("axb( a.b("), [[5, 9]]);
});

test("matches whole words with Git's word characters", () => {
  const match = createMatcher(options("id", { wholeWord: true }));
  assert.deepEqual(match("id idx _id id_ (id)"), [
    [0, 2],
    [16, 18],
  ]);
});

test("runs regexes and skips empty matches", () => {
  assert.deepEqual(
    createMatcher(options("get[A-Z]\\w+", { regex: true, caseSensitive: true }))("getName(); getid; getXy"),
    [
      [0, 7],
      [18, 23],
    ],
  );
  assert.deepEqual(createMatcher(options("x*", { regex: true }))("axxb"), [[1, 3]]);
  assert.deepEqual(createMatcher(options("(?<=\\.)then", { regex: true }))("p.then(then)"), [[2, 6]]);
});

test("gives no spans for a regex JavaScript cannot compile", () => {
  assert.deepEqual(createMatcher(options("(", { regex: true }))("a(b"), []);
});

test("drops the indentation of a shown line", () => {
  const shown = showLine(7, "\t\t  return foo;", [[11, 14]]);
  assert.deepEqual(shown, { line: 7, text: "return foo;", offset: 4, length: 15, ranges: [[7, 10]] });
});

test("keeps indentation that a match starts in", () => {
  assert.equal(showLine(1, "    x", [[2, 5]]).offset, 2);
});

test("shows a window around the first match of a long line", () => {
  const line = `${"a".repeat(1000)}NEEDLE${"b".repeat(1000)}`;
  const shown = showLine(3, line, [
    [1000, 1006],
    [1500, 1506],
  ]);
  assert.equal(shown.offset, 968);
  assert.equal(shown.text.length, MAX_SHOWN);
  assert.equal(shown.length, 2006);
  assert.deepEqual(shown.ranges, [[32, 38]]);
  assert.equal(shown.text.slice(32, 38), "NEEDLE");
});

test("does not cut a surrogate pair at the window's edges", () => {
  // The window would start on the low half of an emoji.
  const line = `${"😀".repeat(200)}ab${"😀".repeat(200)}`;
  const shown = showLine(1, line, [[401, 402]]);
  assert.equal(shown.offset, 368);
  assert.ok(!/^[\udc00-\udfff]/.test(shown.text));
  assert.ok(!/[\ud800-\udbff]$/.test(shown.text));
  assert.equal(shown.text.slice(shown.ranges[0]![0], shown.ranges[0]![1]), "b");
});
