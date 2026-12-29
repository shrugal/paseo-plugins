import assert from "node:assert/strict";
import { test } from "node:test";
import { authorName } from "../client/authors";

const owner = { id: "owner", label: "Owner", service: false };
const bot = { id: "plugin:x", label: "x", service: true };
const guest = { id: "guest", label: "Sam", service: false };

test("a host one person uses names nobody", () => {
  assert.equal(authorName({ accountId: "owner", label: "Owner" }, [owner, bot]), null);
  assert.equal(authorName(undefined, [owner, guest]), null);
  assert.equal(authorName({ accountId: "owner", label: "Owner" }, undefined), null);
});

test("a shared host names the author with the current label", () => {
  assert.equal(authorName({ accountId: "guest", label: "Old name" }, [owner, guest]), "Sam");
});

test("an account that is gone keeps the name stored with the prompt", () => {
  assert.equal(authorName({ accountId: "guest", label: "Sam" }, [owner]), "Sam");
});
