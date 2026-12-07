import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanMessage, describeFailure, retryDelay } from "../server/failures";
import { WaitingError } from "../server/ports";

const UNREACHABLE = new Error(
  "Request failed: Could not reach plugin registry https://plugins.example.com/plugins/acme/notes.json. " +
    "Plugin acme/notes was not installed. Retry or use an explicit npm: or github: source. " +
    "requestType=plugin.source.install.request code=handler_error",
);

test("an unreachable plugin store is a network failure named by its host", () => {
  assert.deepEqual(describeFailure(UNREACHABLE), {
    kind: "network",
    reason: "The plugin store plugins.example.com did not answer",
    store: "plugins.example.com",
  });
});

test("request noise is stripped from messages", () => {
  assert.equal(
    cleanMessage(
      new Error("Request failed: bad theme requestType=plugin.rpc.invoke.request code=handler_error"),
    ),
    "bad theme",
  );
  assert.equal(cleanMessage("plain"), "plain");
});

test("other network errors, waits and real errors are told apart", () => {
  assert.equal(describeFailure(new Error("git clone: Could not resolve host: example.com")).kind, "network");
  assert.equal(describeFailure(new Error("read ECONNRESET")).kind, "network");
  assert.equal(describeFailure(new WaitingError("settings versions differ")).kind, "waiting");
  assert.equal(describeFailure(new Error("Plugin ID is already configured")).kind, "error");
});

test("network retries back off from the base to 30 times it, errors start later and stop at 90 times", () => {
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7].map((attempt) => retryDelay("network", attempt, 10)),
    [10, 20, 40, 80, 160, 300, 300],
  );
  assert.deepEqual(
    [1, 2, 3, 4, 5].map((attempt) => retryDelay("error", attempt, 10)),
    [60, 120, 240, 480, 900],
  );
  assert.equal(retryDelay("waiting", 3, 10), 0);
});
