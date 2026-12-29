import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { itemFromKey, itemKey } from "../client/item-key";

describe("item keys", () => {
  it("names one issue or merge request and reads it back", () => {
    const ref = { kind: "mr" as const, projectPath: "group/sub/project", iid: "12" };
    assert.equal(itemKey(ref), "mr:group/sub/project:12");
    assert.deepEqual(itemFromKey(itemKey(ref)), ref);
  });

  it("rejects anything else a saved tab could hold", () => {
    for (const key of ["", "mr:12", "epic:g/p:1", "issue:g/p:x", "issue:g/p:1:2"]) {
      assert.equal(itemFromKey(key), null, key);
    }
  });
});
