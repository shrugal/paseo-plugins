import assert from "node:assert/strict";
import { test } from "node:test";
import { rewindOptions } from "../client/rewind";

test("offers only what the provider supports", () => {
  assert.deepEqual(rewindOptions(null), []);
  assert.deepEqual(rewindOptions({}), []);
  assert.deepEqual(
    rewindOptions({ supportsRewindConversation: true, supportsRewindBoth: true }).map(({ mode }) => mode),
    ["conversation", "both"],
  );
});
