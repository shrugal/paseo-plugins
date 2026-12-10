import assert from "node:assert/strict";
import { test } from "node:test";
import { expandBraces, pathspecs, splitPatterns, toGlobs } from "../server/globs";

test("splits on commas outside braces", () => {
  assert.deepEqual(splitPatterns(" src, *.{ts,tsx} ,, docs/ "), ["src", "*.{ts,tsx}", "docs/"]);
});

test("expands brace groups, nested and repeated", () => {
  assert.deepEqual(expandBraces("*.{ts,tsx}"), ["*.ts", "*.tsx"]);
  assert.deepEqual(expandBraces("{a,b}/{c,d}"), ["a/c", "a/d", "b/c", "b/d"]);
  assert.deepEqual(expandBraces("x.{j{s,sx},ts}"), ["x.js", "x.jsx", "x.ts"]);
  assert.deepEqual(expandBraces("{only}.ts"), ["{only}.ts"]);
  assert.deepEqual(expandBraces("open{a,b"), ["open{a,b"]);
});

test("caps brace expansion", () => {
  assert.equal(expandBraces("{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}").length, 64);
});

test("matches unanchored patterns at any depth, and folders with their contents", () => {
  assert.deepEqual(toGlobs("*.ts"), ["**/*.ts", "**/*.ts/**"]);
  assert.deepEqual(toGlobs("node_modules"), ["**/node_modules", "**/node_modules/**"]);
  assert.deepEqual(toGlobs("src/"), ["**/src/**"]);
  assert.deepEqual(toGlobs("**/test/**"), ["**/test/**"]);
});

test("anchors patterns that start with / or ./", () => {
  assert.deepEqual(toGlobs("/src"), ["src", "src/**"]);
  assert.deepEqual(toGlobs("./src/*.ts"), ["src/*.ts", "src/*.ts/**"]);
  assert.deepEqual(toGlobs("src\\app"), ["**/src/app", "**/src/app/**"]);
  assert.deepEqual(toGlobs("/"), []);
});

test("builds include and exclude pathspecs", () => {
  assert.deepEqual(pathspecs("", ""), []);
  assert.deepEqual(pathspecs("*.{ts,tsx}", "dist"), [
    ":(glob)**/*.ts",
    ":(glob)**/*.ts/**",
    ":(glob)**/*.tsx",
    ":(glob)**/*.tsx/**",
    ":(glob,exclude)**/dist",
    ":(glob,exclude)**/dist/**",
  ]);
});
