import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { MAX_MATCHES, type FileMatches, type SearchOptions } from "../shared/contract";
import { cleanError, GrepParser, grepArgs, search, SearchError } from "../server/grep";

test("parses records split anywhere across chunks", () => {
  const output = Buffer.from("src/a.ts\x001\x00const a = 1;\r\nwe:ird\nname\x0012\x00x\n");
  for (let cut = 0; cut <= output.length; cut += 1) {
    const parser = new GrepParser();
    const lines = [...parser.push(output.subarray(0, cut)), ...parser.push(output.subarray(cut))];
    assert.deepEqual(lines, [
      { path: "src/a.ts", line: 1, text: "const a = 1;" },
      { path: "we:ird\nname", line: 12, text: "x" },
    ]);
  }
});

test("decodes UTF-8 split between chunks", () => {
  const output = Buffer.from("ä.txt\x003\x00grüße\n");
  const parser = new GrepParser();
  const lines = [
    ...parser.push(output.subarray(0, 2)),
    ...parser.push(output.subarray(2, 15)),
    ...parser.push(output.subarray(15)),
  ];
  assert.deepEqual(lines, [{ path: "ä.txt", line: 3, text: "grüße" }]);
});

const options = (query: string, flags: Partial<SearchOptions> = {}): SearchOptions => ({
  query,
  caseSensitive: false,
  wholeWord: false,
  regex: false,
  include: "",
  exclude: "",
  ...flags,
});

test("builds git grep arguments for each option", () => {
  const args = grepArgs(options("-x", { caseSensitive: true, wholeWord: true, include: "src" }), {
    repository: true,
    pcre: true,
  });
  assert.deepEqual(args.slice(4), [
    "grep",
    "-z",
    "-n",
    "-I",
    "--no-color",
    "--untracked",
    "-w",
    "-F",
    "-e",
    "-x",
    "--",
    ":(glob)**/src",
    ":(glob)**/src/**",
  ]);
  const folder = grepArgs(options("a", { regex: true }), { repository: false, pcre: false });
  assert.ok(folder.includes("--no-index") && folder.includes("--exclude-standard") && folder.includes("-i"));
  assert.ok(folder.includes("-E") && !folder.includes("-P"));
});

test("keeps the gist of Git's error", () => {
  assert.equal(
    cleanError("fatal: command line, 'a(': missing closing parenthesis\n"),
    "command line, 'a(': missing closing parenthesis",
  );
});

let repo: string;
let folder: string;

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" });

before(() => {
  repo = mkdtempSync(path.join(tmpdir(), "file-search-repo-"));
  git(repo, "init", "-q");
  mkdirSync(path.join(repo, "src"));
  mkdirSync(path.join(repo, "dist"));
  writeFileSync(path.join(repo, "src", "a.ts"), "const needle = 1;\n// Needle\nneedles(needle)\n");
  writeFileSync(path.join(repo, "src", "b.md"), "a needle\n");
  writeFileSync(path.join(repo, "dist", "a.js"), "needle\n");
  writeFileSync(path.join(repo, "ignored.txt"), "needle\n");
  writeFileSync(path.join(repo, "binary.dat"), Buffer.from("needle\0\x01\x02"));
  writeFileSync(path.join(repo, ".gitignore"), "ignored.txt\n");
  writeFileSync(path.join(repo, "many.txt"), "needle\n".repeat(MAX_MATCHES + 50));
  git(repo, "add", "src");

  folder = mkdtempSync(path.join(tmpdir(), "file-search-folder-"));
  mkdirSync(path.join(folder, "deps"));
  writeFileSync(path.join(folder, "x.txt"), "needle here\n");
  writeFileSync(path.join(folder, "deps", "y.txt"), "needle there\n");
  writeFileSync(path.join(folder, ".gitignore"), "deps\n");
});

after(() => {
  rmSync(repo, { recursive: true, force: true });
  rmSync(folder, { recursive: true, force: true });
});

async function collect(
  directory: string,
  searchOptions: SearchOptions,
  signal = new AbortController().signal,
) {
  const batches: FileMatches[][] = [];
  const result = await search({
    directory,
    options: searchOptions,
    signal,
    onFiles: async (files) => {
      batches.push(files);
    },
  });
  const byPath = new Map<string, FileMatches["matches"]>();
  for (const file of batches.flat())
    byPath.set(file.path, [...(byPath.get(file.path) ?? []), ...file.matches]);
  return { ...result, byPath };
}

test("searches tracked and untracked files, without ignored or binary ones", async () => {
  const { byPath, truncated } = await collect(repo, options("needle", { exclude: "many.txt" }));
  assert.equal(truncated, false);
  assert.deepEqual([...byPath.keys()].sort(), ["dist/a.js", "src/a.ts", "src/b.md"]);
  assert.deepEqual(
    byPath.get("src/a.ts")!.map((match) => [match.line, match.text, match.ranges]),
    [
      [1, "const needle = 1;", [[6, 12]]],
      [2, "// Needle", [[3, 9]]],
      [
        3,
        "needles(needle)",
        [
          [0, 6],
          [8, 14],
        ],
      ],
    ],
  );
});

test("applies case, whole word and the file filters", async () => {
  const { byPath } = await collect(
    repo,
    options("needle", { caseSensitive: true, wholeWord: true, include: "*.{ts,md}", exclude: "b.md" }),
  );
  assert.deepEqual([...byPath.keys()], ["src/a.ts"]);
  assert.deepEqual(
    byPath.get("src/a.ts")!.map((match) => match.line),
    [1, 3],
  );
});

test("searches with a regex", async () => {
  const { byPath } = await collect(repo, options("need(?=les)", { regex: true }));
  assert.deepEqual([...byPath.keys()], ["src/a.ts"]);
  assert.deepEqual(byPath.get("src/a.ts")![0]!.ranges, [[0, 4]]);
});

test("stops at the result limit", async () => {
  const { byPath, truncated } = await collect(repo, options("needle", { include: "many.txt" }));
  assert.equal(truncated, true);
  assert.equal(byPath.get("many.txt")!.length, MAX_MATCHES);
});

test("searches a folder that is no Git repository, honoring its .gitignore", async () => {
  const { byPath } = await collect(folder, options("needle"));
  assert.deepEqual([...byPath.keys()], ["x.txt"]);
});

test("reports Git's error for a bad regex", async () => {
  await assert.rejects(collect(repo, options("a(", { regex: true })), SearchError);
});

test("stops when the subscriber leaves", async () => {
  const controller = new AbortController();
  controller.abort();
  const { byPath } = await collect(repo, options("needle"), controller.signal);
  assert.equal(byPath.size, 0);
});
