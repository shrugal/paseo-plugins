import assert from "node:assert/strict";
import { test } from "node:test";
import { findSvgIconProblem } from "@getpaseo/plugin";
import { colorScheme, desaturate, mix, parseColor, syntaxTheme, withAlpha } from "../client/colors";
import { fileIconName, fileIconSvg } from "../client/file-icon";
import { ICON_BY_EXTENSION, ICONS } from "../client/file-icons";
import { requestFocus, selectedText, takeFocusRequest } from "../client/focus";
import {
  appendFiles,
  countMatches,
  DEFAULT_CODE_SIZE,
  EXPANDED,
  nextLevel,
  plural,
  resultRows,
  rowHeight,
  splitPath,
  toggleRow,
  type Row,
} from "../client/results";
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
  const theme = (surface0: string, appearance?: "light" | "dark") => ({ appearance, colors: { surface0 } });
  assert.equal(colorScheme(theme("#ffffff")), "light");
  assert.equal(colorScheme(theme("#18181b")), "dark");
  assert.equal(colorScheme(theme("#18181b", "light")), "light", "the theme's own word wins");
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

const rowNames = (rows: Row[]) =>
  rows.map((row) =>
    row.kind === "match"
      ? `${"  ".repeat(row.depth)}${row.match.line}`
      : `${"  ".repeat(row.depth)}${row.kind === "folder" ? `${row.label}/ (${row.count})` : splitPath(row.file.path)[0]}${row.collapsed ? " +" : ""}`,
  );

test("lists files with their folder and hides the matches of collapsed ones", () => {
  const files: FileMatches[] = [
    { path: "src/a.ts", matches: [match(1, "x"), match(2, "y")] },
    { path: "b", matches: [match(5, "z")] },
  ];
  const rows = resultRows(files, "list", toggleRow(EXPANDED, "f:src/a.ts"));
  assert.deepEqual(rowNames(rows), ["a.ts +", "b", "  5"]);
  assert.deepEqual(
    rows.map((row) => (row.kind === "file" ? row.folder : null)),
    ["src", "", null],
  );
  assert.deepEqual(splitPath("src/app/main.ts"), ["main.ts", "src/app"]);
  assert.deepEqual(splitPath("README.md"), ["README.md", ""]);
  assert.equal(plural(1, "file"), "1 file");
  assert.equal(plural(2000, "result"), "2,000 results");
});

const tree: FileMatches[] = [
  { path: "plugins/search/client/panel.tsx", matches: [match(3, "a")] },
  { path: "plugins/search/client/results.ts", matches: [match(7, "b"), match(9, "c")] },
  { path: "plugins/search/README.md", matches: [match(1, "d")] },
  { path: "package.json", matches: [match(2, "e")] },
];

test("puts files under their folders, with chains of single folders on one row", () => {
  assert.deepEqual(rowNames(resultRows(tree, "tree", EXPANDED)), [
    "plugins/search/ (4)",
    "  client/ (3)",
    "    panel.tsx",
    "      3",
    "    results.ts",
    "      7",
    "      9",
    "  README.md",
    "    1",
    "package.json",
    "  2",
  ]);
  const row = resultRows(tree, "tree", EXPANDED)[1]!;
  assert.equal(row.kind === "folder" && row.key, "d:plugins/search/client");
});

test("opens the tree as far as the expand button's level, then as rows are toggled", () => {
  const first = { level: "first" as const, toggled: new Set<string>() };
  assert.deepEqual(rowNames(resultRows(tree, "tree", first)), [
    "plugins/search/ (4)",
    "  client/ (3) +",
    "  README.md +",
    "package.json",
    "  2",
  ]);
  assert.deepEqual(rowNames(resultRows(tree, "tree", toggleRow(first, "d:plugins/search/client"))), [
    "plugins/search/ (4)",
    "  client/ (3)",
    "    panel.tsx +",
    "    results.ts +",
    "  README.md +",
    "package.json",
    "  2",
  ]);
  const none = { level: "none" as const, toggled: new Set<string>() };
  assert.deepEqual(rowNames(resultRows(tree, "tree", none)), ["plugins/search/ (4) +", "package.json +"]);
  assert.deepEqual(
    toggleRow(toggleRow(none, "f:package.json"), "f:package.json").toggled,
    new Set(),
    "a second toggle undoes the first",
  );
});

test("grows match rows with the code font size", () => {
  assert.equal(rowHeight({ kind: "match" }, false, DEFAULT_CODE_SIZE), 22);
  assert.equal(rowHeight({ kind: "match" }, true, DEFAULT_CODE_SIZE), 36);
  assert.equal(rowHeight({ kind: "match" }, false, 20), 34);
  assert.equal(rowHeight({ kind: "match" }, false, 9), 22);
  assert.equal(rowHeight({ kind: "file" }, false, 20), 29);
});

test("steps the expand button through the levels a view has", () => {
  assert.equal(nextLevel("all", "tree", tree), "first");
  assert.equal(nextLevel("first", "tree", tree), "none");
  assert.equal(nextLevel("none", "tree", tree), "all");
  assert.equal(nextLevel("all", "list", tree), "none");
  assert.equal(nextLevel("first", "list", tree), "none", "the list's top level is all of it");
  assert.equal(nextLevel("none", "list", tree), "all");
  const flat = [{ path: "a.ts", matches: [match(1, "x")] }];
  assert.equal(nextLevel("all", "tree", flat), "none", "a tree without folders has one level");
});

test("picks a file's icon by its extension and tones its colors down like the Files tab", () => {
  assert.equal(fileIconName("panel.tsx"), "react_ts");
  assert.equal(fileIconName("README.MD"), "markdown");
  assert.equal(fileIconName(".gitignore"), "file");
  assert.equal(fileIconName("Makefile"), "file");
  assert.equal(fileIconName("archive."), "file");
  for (const icon of new Set(Object.values(ICON_BY_EXTENSION))) assert.ok(ICONS[icon], icon);
  for (const [name, svg] of Object.entries(ICONS)) assert.equal(findSvgIconProblem(svg), null, name);
  // The values Paseo 0.20.1 draws for the JSON icon and its chevrons in the dark theme.
  assert.equal(desaturate("#f9a825", 0.65), "#e4b06d");
  assert.ok(fileIconSvg("package.json").includes('fill="#e4b06d"'));
  assert.ok(fileIconSvg("kotlin.kt").includes('fill="url(#a)"'), "references are left alone");
  assert.equal(mix("rgb(161, 165, 164)", "#181b1a", 0.35, "x"), "rgb(113, 117, 116)");
  assert.equal(mix("nope", "#000", 0.5, "fallback"), "fallback");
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
