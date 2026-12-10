import assert from "node:assert/strict";
import { test } from "node:test";
import { colorScheme, parseColor, syntaxTheme, withAlpha } from "../client/colors";
import { requestFocus, selectedText, takeFocusRequest } from "../client/focus";
import { appendFiles, countMatches, plural, resultRows, splitPath } from "../client/results";
import { buildSpans } from "../client/spans";
import { TokenStore, type FetchTokens } from "../client/tokens";
import type { FileMatches, Match } from "../shared/contract";

const match = (line: number, text: string, extra: Partial<Match> = {}): Match => ({
  line,
  text,
  offset: 0,
  length: text.length,
  ranges: [],
  ...extra,
});

test("reads Paseo's syntax theme, with its default as the fallback", () => {
  const storage = (value: string | null) => ({ getItem: () => value });
  assert.equal(syntaxTheme(storage(JSON.stringify({ syntaxTheme: "dracula" }))), "dracula");
  assert.equal(syntaxTheme(storage(JSON.stringify({ theme: "dark" }))), "one");
  assert.equal(syntaxTheme(storage("{broken")), "one");
  assert.equal(syntaxTheme(undefined), "one");
});

test("reads colors and picks the syntax scheme from the surface", () => {
  assert.deepEqual(parseColor("#0af"), [0, 170, 255]);
  assert.deepEqual(parseColor("#112233cc"), [17, 34, 51]);
  assert.deepEqual(parseColor("rgba(1, 2, 3, 0.5)"), [1, 2, 3]);
  assert.equal(parseColor("var(--x)"), null);
  assert.equal(colorScheme("#ffffff"), "light");
  assert.equal(colorScheme("#18181b"), "dark");
  assert.equal(withAlpha("#ff0000", 0.5, "x"), "rgba(255, 0, 0, 0.5)");
  assert.equal(withAlpha("transparent", 0.5, "x"), "x");
});

test("prefills the query only from a short single-line selection", () => {
  assert.equal(selectedText({ toString: () => "getName" }), "getName");
  assert.equal(selectedText({ toString: () => "two\nlines" }), undefined);
  assert.equal(selectedText({ toString: () => "   " }), undefined);
  assert.equal(selectedText({ toString: () => "x".repeat(201) }), undefined);
  assert.equal(selectedText(null), undefined);
  requestFocus("w1", "query");
  assert.deepEqual(takeFocusRequest("w1"), { query: "query" });
  assert.equal(takeFocusRequest("w1"), undefined);
});

test("cuts a row where its color or match marking changes", () => {
  assert.deepEqual(
    buildSpans(
      "const foo = 1;",
      [[6, 9]],
      [
        [5, 0],
        [1, -1],
        [3, 1],
        [3, -1],
        [1, 2],
      ],
    ),
    [
      { text: "const", color: 0, match: false },
      { text: " ", color: -1, match: false },
      { text: "foo", color: 1, match: true },
      { text: " = ", color: -1, match: false },
      { text: "1", color: 2, match: false },
      { text: ";", color: -1, match: false },
    ],
  );
  assert.deepEqual(buildSpans("ab", [[1, 2]], null), [
    { text: "a", color: -1, match: false },
    { text: "b", color: -1, match: true },
  ]);
});

test("joins a file that continues in the next batch", () => {
  const first: FileMatches[] = [{ path: "a", matches: [match(1, "x")] }];
  const joined = appendFiles(first, [
    { path: "a", matches: [match(2, "y")] },
    { path: "b", matches: [match(1, "z")] },
  ]);
  assert.deepEqual(
    joined.map((file) => [file.path, file.matches.map((item) => item.line)]),
    [
      ["a", [1, 2]],
      ["b", [1]],
    ],
  );
  assert.equal(first[0]!.matches.length, 1, "the earlier state is left alone");
  assert.equal(countMatches(joined), 3);
});

test("lists rows and hides those of collapsed files", () => {
  const files: FileMatches[] = [
    { path: "a", matches: [match(1, "x"), match(2, "y")] },
    { path: "b", matches: [match(5, "z")] },
  ];
  assert.deepEqual(
    resultRows(files, new Set(["a"])).map((row) =>
      row.kind === "file" ? `${row.file.path}${row.collapsed ? "+" : "-"}` : row.match.line,
    ),
    ["a+", "b-", 5],
  );
  assert.deepEqual(splitPath("src/app/main.ts"), ["main.ts", "src/app"]);
  assert.deepEqual(splitPath("README.md"), ["README.md", ""]);
  assert.equal(plural(1, "file"), "1 file");
  assert.equal(plural(2000, "result"), "2,000 results");
});

test("asks once per row for tokens and drops those of a changed line", async () => {
  const calls: { path: string; lines: number[] }[] = [];
  const fetchTokens: FetchTokens = async (path, lines) => {
    calls.push({ path, lines: lines.map((line) => line.line) });
    return {
      palette: path === "a" ? ["#111", "#222"] : ["#222"],
      lines: lines.map((line) =>
        line.line === 3
          ? { length: 99, tokens: [[1, 0]] }
          : { length: 4, tokens: [[4, line.line === 1 ? 1 : 0]] },
      ),
    };
  };
  const store = new TokenStore(fetchTokens);
  let changes = 0;
  store.subscribe(() => (changes += 1));
  const file: FileMatches = { path: "a", matches: [match(1, "abcd"), match(3, "abcd")] };
  store.ensure(file);
  store.ensure(file);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [{ path: "a", lines: [1, 3] }]);
  assert.equal(changes, 1);
  assert.deepEqual(store.get("a")?.lines.get(1), [[4, 1]]);
  assert.equal(store.get("a")?.lines.get(3), null, "the file changed since the search");

  store.ensure({ path: "a", matches: [...file.matches, match(7, "wxyz")] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls[1], { path: "a", lines: [7] });
  assert.deepEqual(store.get("a")?.palette, ["#111", "#222"]);
  assert.deepEqual(store.get("a")?.lines.get(7), [[4, 0]], "renumbered into the file's palette");
});
