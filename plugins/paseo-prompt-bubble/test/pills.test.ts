import assert from "node:assert/strict";
import { test } from "node:test";
import { markPills, mayNameCommand } from "../client/pills";

const commands = [
  { name: "review", kind: "command" },
  { name: "dataviz", kind: "skill" },
];

test("a file mention becomes its path in inline code", () => {
  assert.equal(markPills('See @"src/a b.ts", please', [], true), "See `src/a b.ts`, please");
  assert.equal(markPills('@"a\\"b.ts"', [], true), '`a"b.ts`');
  assert.equal(markPills('@"a`b.ts"', [], true), "`` a`b.ts ``");
  assert.equal(markPills('me@"x"', [], true), 'me@"x"');
});

test("a command counts only at the start of the prompt, a skill anywhere", () => {
  assert.equal(markPills("/review now", commands, true), "**/review** now");
  assert.equal(markPills("run /review now", commands, true), "run /review now");
  assert.equal(markPills("/review now", commands, false), "/review now");
  assert.equal(markPills("one\n/review", commands, true), "one\n/review");
  assert.equal(markPills("use /dataviz\n/dataviz", commands, false), "use **/dataviz**\n**/dataviz**");
});

test("a name's own Markdown characters are escaped", () => {
  assert.equal(markPills("/my_*skill", [{ name: "my_*skill", kind: "skill" }], true), "**/my\\_\\*skill**");
});

test("unknown names and paths stay as written", () => {
  assert.equal(markPills("/nope /usr/bin /review/x", commands, true), "/nope /usr/bin /review/x");
});

test("code and links stay as written", () => {
  for (const text of [
    'a `@"x.ts" /dataviz` b',
    'a `` ` @"x.ts" `` b',
    '```\n@"x.ts"\n/dataviz\n```',
    '~~~ts\n```\n@"x.ts"\n~~~',
    "[a /dataviz b](https://example.com)",
  ])
    assert.equal(markPills(text, commands, true), text);
  assert.equal(markPills('```\ncode\n```\n@"x.ts"', [], true), "```\ncode\n```\n`x.ts`");
});

test("mayNameCommand asks for commands only when one could be named", () => {
  assert.equal(mayNameCommand("/review"), true);
  assert.equal(mayNameCommand("run\n/dataviz"), true);
  assert.equal(mayNameCommand("src/a.ts and 1 / 2"), false);
});
