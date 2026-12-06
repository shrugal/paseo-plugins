import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeQuote, isLongQuote, parseFields, parsePrompt, splitCodeBlocks } from "../client/blocks";

test("plain Markdown stays one segment", () => {
  assert.deepEqual(parsePrompt("**Bold** and a [link](https://example.com)\n\n- one\n- two"), [
    { type: "markdown", text: "**Bold** and a [link](https://example.com)\n\n- one\n- two" },
  ]);
});

test("an empty prompt has no segments", () => {
  assert.deepEqual(parsePrompt("  \n "), []);
});

test("chat-selection blocks become annotations between Markdown", () => {
  const text = [
    "Please look at these:",
    "",
    '<chat-selection from="assistant">',
    '  text: "The cache is \\"warm\\" after the first run."',
    "  feedback: Is that true?",
    "  Second line of the comment",
    "</chat-selection>",
    "",
    "<chat-selection>",
    '  text: "const x = 1;\\nconst y = 2;"',
    "  code: ts",
    "</chat-selection>",
    "",
    "Thanks!",
  ].join("\n");

  assert.deepEqual(parsePrompt(text), [
    { type: "markdown", text: "Please look at these:" },
    {
      type: "annotation",
      kind: "chat-selection",
      label: "From the reply",
      quote: 'The cache is "warm" after the first run.',
      feedback: "Is that true?\nSecond line of the comment",
    },
    {
      type: "annotation",
      kind: "chat-selection",
      label: "Selected text",
      quote: "const x = 1;\nconst y = 2;",
      code: "ts",
      feedback: "",
    },
    { type: "markdown", text: "Thanks!" },
  ]);
});

test("a selection from the user's own prompt is labelled as such", () => {
  const [segment] = parsePrompt('<chat-selection from="user">\n  text: "hi"\n</chat-selection>');
  assert.equal(segment?.type === "annotation" && segment.label, "From your prompt");
});

test("feedback keeps lines that look like fields", () => {
  const fields = parseFields('  text: "a"\n  feedback: first\n  code: not a field here\n  last');
  assert.deepEqual(fields, { text: '"a"', feedback: "first\ncode: not a field here\nlast" });
});

test("browser-element blocks show the host and selector", () => {
  const text = [
    '<browser-element url="https://shop.example.com/products?page=2">',
    "  selector: #content > h1 > b",
    '  text: "Find the best products"',
    "  size: 688x219",
    "  feedback: Make this bigger",
    "</browser-element>",
  ].join("\n");
  assert.deepEqual(parsePrompt(text), [
    {
      type: "annotation",
      kind: "browser-element",
      label: "Element on shop.example.com",
      quote: "Find the best products",
      detail: "#content > h1 > b",
      feedback: "Make this bigger",
    },
  ]);
});

test("an unterminated block stays Markdown", () => {
  const text = '<chat-selection from="assistant">\n  text: "half"';
  assert.deepEqual(parsePrompt(text), [{ type: "markdown", text }]);
});

test("decodeQuote reads JSON strings and leaves other text alone", () => {
  assert.equal(decodeQuote('"a\\nb"'), "a\nb");
  assert.equal(decodeQuote('"broken'), '"broken');
  assert.equal(decodeQuote("  plain  "), "plain");
});

test("isLongQuote folds long or many-line quotes", () => {
  assert.equal(isLongQuote("short"), false);
  assert.equal(isLongQuote("x".repeat(281)), true);
  assert.equal(isLongQuote("1\n2\n3\n4\n5"), true);
});

test("fenced code blocks split from the Markdown around them", () => {
  const text = ["Intro", "", "```ts", "const a = 1;", "", "  indented();", "```", "", "After"].join("\n");
  assert.deepEqual(splitCodeBlocks(text), [
    { type: "markdown", text: "Intro" },
    { type: "code", code: "const a = 1;\n\n  indented();", language: "ts" },
    { type: "markdown", text: "After" },
  ]);
});

test("a fence closes only with the same character and at least its length", () => {
  const text = ["````", "```", "~~~", "````", "~~~", "tilde", "~~~~"].join("\n");
  assert.deepEqual(splitCodeBlocks(text), [
    { type: "code", code: "```\n~~~" },
    { type: "code", code: "tilde" },
  ]);
});

test("an indented fence loses that indent and an unclosed one runs to the end", () => {
  assert.deepEqual(splitCodeBlocks("  ```\n  two\n    four\n"), [{ type: "code", code: "two\n  four\n" }]);
});

test("inline backticks and Markdown without fences stay one part", () => {
  assert.deepEqual(splitCodeBlocks("Use `npm test` or ```x``` inline"), [
    { type: "markdown", text: "Use `npm test` or ```x``` inline" },
  ]);
});
