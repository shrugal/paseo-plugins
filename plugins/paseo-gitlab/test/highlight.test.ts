import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  highlightDiff,
  highlightLine,
  highlightText,
  kindOf,
  languageOf,
  spanTokens,
  type DiffLineText,
  type HighlightSpan,
  type Token,
} from "../client/ui/highlight";
import { parserFrom, type HostHighlightEngine, type HostToken } from "../client/ui/host-parser";
import { metroModuleIds } from "../client/ui/metro";

const kinds = (text: string, language: string | null, inBlock = false) =>
  highlightLine(text, language, { inBlock })
    .tokens.filter((token) => token.text.trim())
    .map((token) => [token.kind, token.text.trim()]);

describe("languageOf", () => {
  it("maps extensions and Bazel file names", () => {
    assert.equal(languageOf("src/a/ChatContext.java"), "java");
    assert.equal(languageOf("js/app/x.tsx"), "ts");
    assert.equal(languageOf("services/x/BUILD"), "starlark");
    assert.equal(languageOf("README"), null);
  });
});

describe("highlightLine", () => {
  it("splits Java into keywords, types, strings, numbers and annotations", () => {
    assert.deepEqual(kinds('@Override private static final String NAME = "x"; int n = 42;', "java"), [
      ["annotation", "@Override"],
      ["keyword", "private"],
      ["keyword", "static"],
      ["keyword", "final"],
      ["type", "String"],
      ["plain", "NAME ="],
      ["string", '"x"'],
      ["plain", ";"],
      ["keyword", "int"],
      ["plain", "n ="],
      ["number", "42"],
      ["plain", ";"],
    ]);
  });

  it("treats line comments and escaped quotes correctly", () => {
    assert.deepEqual(kinds('return "a\\"b"; // done', "java"), [
      ["keyword", "return"],
      ["string", '"a\\"b"'],
      ["plain", ";"],
      ["comment", "// done"],
    ]);
  });

  it("carries an open block comment to the next line", () => {
    const first = highlightLine("int a; /** starts", "java");
    assert.equal(first.state.inBlock, true);
    const second = highlightLine(" * still */ return a;", "java", first.state);
    assert.equal(second.tokens[0]?.kind, "comment");
    assert.equal(second.state.inBlock, false);
    assert.ok(second.tokens.some((token) => token.kind === "keyword" && token.text === "return"));
  });

  it("leaves unknown files plain", () => {
    assert.deepEqual(highlightLine("anything at all", null).tokens, [
      { text: "anything at all", kind: "plain" },
    ]);
  });
});

const named = (tokens: Token[]) =>
  tokens.filter((token) => token.text.trim()).map((token) => [token.kind, token.text]);

const commentParser = (text: string): HighlightSpan[] => {
  const spans: HighlightSpan[] = [];
  for (const match of text.matchAll(/\/\*[\s\S]*?(\*\/|$)|\bint\b/g)) {
    spans.push({
      from: match.index ?? 0,
      to: (match.index ?? 0) + match[0].length,
      classes: match[0] === "int" ? "keyword" : "comment",
    });
  }
  return spans;
};

const line = (kind: DiffLineText["kind"], text: string, newLine: number | null = null): DiffLineText => ({
  kind,
  text,
  newLine,
});

describe("kindOf", () => {
  it("picks the strongest kind among a span's classes", () => {
    assert.equal(kindOf("definition keyword"), "keyword");
    assert.equal(kindOf("string comment"), "comment");
    assert.equal(kindOf("definition"), "definition");
    assert.equal(kindOf("tok-variableName"), "plain");
  });
});

describe("spanTokens", () => {
  it("splits spans at line ends and fills the gaps with plain text", () => {
    const lines = ["int a; /* one", "two */ int b;"];
    assert.deepEqual(spanTokens(lines, commentParser(lines.join("\n"))).map(named), [
      [
        ["keyword", "int"],
        ["plain", " a; "],
        ["comment", "/* one"],
      ],
      [
        ["comment", "two */"],
        ["keyword", "int"],
        ["plain", " b;"],
      ],
    ]);
  });
});

describe("highlightText", () => {
  it("falls back to the line tokenizer without a parser or when it styles nothing", () => {
    assert.deepEqual(highlightText(["int a;"], "java", null).map(named), [
      [
        ["keyword", "int"],
        ["plain", " a;"],
      ],
    ]);
    assert.deepEqual(highlightText(["int a;"], "java", () => []).map(named), [
      [
        ["keyword", "int"],
        ["plain", " a;"],
      ],
    ]);
  });
});

describe("highlightDiff", () => {
  const diff = [
    line("hunk", "@@ -1,2 +1,2 @@"),
    line("removed", "/* gone"),
    line("added", "int kept;", 1),
    line("context", "int shared;", 2),
    line("hunk", "@@ -9 +9 @@"),
    line("added", "int later;", 9),
  ];

  it("parses each side of a hunk on its own, so a removed comment does not reach added lines", () => {
    for (const parse of [commentParser, null]) {
      const tokens = highlightDiff(diff, "java", parse);
      assert.equal(tokens[1]![0]!.kind, "comment");
      assert.equal(tokens[2]![0]!.kind, "keyword");
      assert.equal(tokens[3]![0]!.kind, "keyword");
      assert.deepEqual(tokens[0], []);
    }
  });

  it("parses hunks apart", () => {
    const open = [
      line("hunk", "@@"),
      line("added", "/* open", 1),
      line("hunk", "@@"),
      line("added", "int x;", 9),
    ];
    assert.equal(highlightDiff(open, "java", commentParser)[3]![0]!.kind, "keyword");
  });

  it("uses the whole file's tokens for lines that match it", () => {
    const lines = ["int kept;", "/* other */"];
    const file = { lines, tokens: lines.map((): Token[] => [{ text: "x", kind: "string" }]) };
    const tokens = highlightDiff(diff, "java", commentParser, file);
    assert.equal(tokens[1]![0]!.kind, "comment", "removed lines keep their own tokens");
    assert.equal(tokens[2]![0]!.kind, "string", "line 1 matches the file");
    assert.equal(tokens[3]![0]!.kind, "keyword", "line 2 of the file has other text");
  });
});

describe("parserFrom", () => {
  const engine = (lines: HostToken[][]): HostHighlightEngine => ({
    isLanguageSupported: (path) => path.endsWith(".ts"),
    highlightCode: () => lines,
  });

  it("turns the tokens of Paseo's highlighter into spans across lines", () => {
    const parse = parserFrom(
      engine([
        [
          { text: "const", style: "keyword" },
          { text: " a = ", style: null },
          { text: "1", style: "number" },
        ],
        [],
        [{ text: "// done", style: "comment" }],
      ]),
    );
    const text = "const a = 1\n\n// done";
    const spans = parse(text, "a.ts");
    assert.deepEqual(
      spans?.map(({ from, to, classes }) => [text.slice(from, to), classes]),
      [
        ["const", "keyword"],
        ["1", "number"],
        ["// done", "comment"],
      ],
    );
  });

  it("leaves unknown languages, mismatched text and failures to the line tokenizer", () => {
    assert.equal(parserFrom(engine([]))("x", "BUILD"), null);
    assert.equal(parserFrom(engine([[{ text: "other", style: null }]]))("x", "a.ts"), null);
    const broken = { ...engine([]), highlightCode: () => assert.fail("engine error") };
    assert.equal(parserFrom(broken)("x", "a.ts"), null);
  });
});

describe("metroModuleIds", () => {
  it("finds the ids of the modules that export a name", () => {
    const bundle = [
      '__d(function(g,r,i,a,m,e,d){Object.defineProperty(e,"highlightTree",{get:function(){return h}})},12,[1,2]);',
      "__d(function(g,r,i,a,m,e,d){e.other=1},13,[]);",
      '__d(function(g,r,i,a,m,e,d){Object.defineProperty(e,"highlightTree",{})},140,[]);',
    ].join("\n");
    assert.deepEqual(metroModuleIds(bundle, "highlightTree"), [12, 140]);
    assert.deepEqual(metroModuleIds(bundle, "missing"), []);
  });
});
