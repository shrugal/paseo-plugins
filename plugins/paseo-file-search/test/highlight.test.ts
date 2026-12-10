import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { resolveSyntaxColors } from "@getpaseo/highlight";
import { highlight, lineRuns, resolveInside } from "../server/highlight";

let root: string;
let outside: string;

before(() => {
  root = mkdtempSync(path.join(tmpdir(), "file-search-highlight-"));
  outside = mkdtempSync(path.join(tmpdir(), "file-search-outside-"));
  mkdirSync(path.join(root, "src"));
  writeFileSync(
    path.join(root, "src", "Name.php"),
    "<?php\r\nclass Name {\r\n    public function getName(): string { return 'x'; }\r\n}\r\n",
  );
  writeFileSync(path.join(root, "notes.unknown"), "plain\n");
  writeFileSync(path.join(outside, "secret.ts"), "const secret = 1;\n");
  symlinkSync(path.join(outside, "secret.ts"), path.join(root, "link.ts"));
});

after(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

test("keeps paths inside the workspace", async () => {
  assert.ok((await resolveInside(root, "src/Name.php"))?.endsWith(path.join("src", "Name.php")));
  assert.equal(await resolveInside(root, "../x"), null);
  assert.equal(await resolveInside(root, path.join(outside, "secret.ts")), null);
  assert.equal(await resolveInside(root, "link.ts"), null);
  assert.equal(await resolveInside(root, "missing.ts"), null);
});

test("cuts a line's tokens to a window and merges equal colors", () => {
  const tokens = [
    { text: "  ", style: null },
    { text: "return", style: "keyword" as const },
    { text: " ", style: null },
    { text: "a", style: "variable" as const },
    { text: "b", style: "variable" as const },
  ];
  const color = (style: string | null) => (style === "keyword" ? 0 : style === "variable" ? 1 : -1);
  assert.deepEqual(lineRuns(tokens, 2, 11, color), [
    [6, 0],
    [1, -1],
    [2, 1],
  ]);
  assert.deepEqual(lineRuns(tokens, 4, 6, color), [[2, 0]]);
});

test("colors a PHP line from the whole file, not from the line alone", async () => {
  const source = "    public function getName(): string { return 'x'; }";
  const result = await highlight(root, {
    path: "src/Name.php",
    lines: [{ line: 3, from: 4, to: source.length }],
    theme: "one",
    scheme: "dark",
  });
  const line = result.lines[0]!;
  assert.equal(line.length, source.length);
  assert.equal(
    line.tokens.reduce((sum, [length]) => sum + length, 0),
    source.length - 4,
  );
  const colors = resolveSyntaxColors("one", "dark");
  assert.equal(result.palette[line.tokens[0]![1]], colors.keyword, "`public` is a keyword");
  assert.ok(result.palette.includes(colors.string));
});

test("falls back to Paseo's default theme and plain lines", async () => {
  const result = await highlight(root, {
    path: "src/Name.php",
    lines: [
      { line: 2, from: 0, to: 12 },
      { line: 99, from: 0, to: 1 },
    ],
    theme: "no-such-theme",
    scheme: "light",
  });
  assert.ok(result.palette.includes(resolveSyntaxColors("one", "light").keyword));
  assert.equal(result.lines[1], null);
  const plain = await highlight(root, {
    path: "notes.unknown",
    lines: [{ line: 1, from: 0, to: 5 }],
    theme: "one",
    scheme: "dark",
  });
  assert.deepEqual(plain, { palette: [], lines: [null] });
});

test("parses a file again after it changes", async () => {
  const file = path.join(root, "src", "Change.ts");
  const ask = () =>
    highlight(root, {
      path: "src/Change.ts",
      lines: [{ line: 1, from: 0, to: 40 }],
      theme: "one",
      scheme: "dark",
    });
  writeFileSync(file, "const a = 1;\n");
  assert.equal((await ask()).lines[0]!.length, 12);
  writeFileSync(file, "// a longer comment line\n");
  utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.equal((await ask()).lines[0]!.length, 24);
});
