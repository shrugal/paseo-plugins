import assert from "node:assert/strict";
import { test } from "node:test";
import { REMOVED, type PluginSource } from "../server/entries";
import { installReference, planPlugin } from "../server/plan";
import { gitPlugin, registryPlugin } from "./helpers";

test("install references match Paseo's source format and pin the revision", () => {
  const git: PluginSource = { kind: "git", remote: "https://example.com/a/b.git", pluginPath: "plugins/x" };
  const npm: PluginSource = { kind: "npm", packageName: "@acme/x", pluginPath: "." };
  const registry: PluginSource = {
    kind: "git",
    registry: { url: "https://plugins.example.com", id: "acme/x" },
    remote: "https://example.com/a/b.git",
    pluginPath: ".",
  };
  assert.deepEqual(installReference(git, "abc123"), {
    source: "git:https://example.com/a/b.git:plugins/x",
    ref: "abc123",
  });
  assert.deepEqual(installReference(npm, "1.2.3"), { source: "npm:@acme/x@1.2.3" });
  assert.deepEqual(installReference(registry, "abc123"), { source: "plugins.example.com/acme/x" });
});

test("a missing plugin is installed, and disabled when the source host has it off", () => {
  assert.deepEqual(planPlugin("demo", REMOVED, gitPlugin("r1", false)), [
    {
      type: "install",
      pluginId: "demo",
      source: "git:https://example.com/acme/plugins.git:plugins/demo",
      ref: "r1",
    },
    { type: "disable", pluginId: "demo" },
  ]);
});

test("a removal removes the plugin, and nothing happens when it is already gone", () => {
  assert.deepEqual(planPlugin("demo", gitPlugin("r1"), REMOVED), [{ type: "remove", pluginId: "demo" }]);
  assert.deepEqual(planPlugin("demo", REMOVED, REMOVED), []);
});

test("a new revision updates to exactly that revision, and the enabled state follows", () => {
  assert.deepEqual(planPlugin("demo", gitPlugin("r1"), gitPlugin("r2", false)), [
    { type: "update", pluginId: "demo", selection: { kind: "git", ref: "r2" } },
    { type: "disable", pluginId: "demo" },
  ]);
});

test("store plugins update to the store's reviewed version", () => {
  assert.deepEqual(planPlugin("demo", registryPlugin("1.0.0"), registryPlugin("1.1.0")), [
    { type: "update", pluginId: "demo" },
  ]);
});

test("a plugin from another source is reinstalled", () => {
  assert.deepEqual(
    planPlugin("demo", registryPlugin("1.0.0"), gitPlugin("r1")).map((action) => action.type),
    ["remove", "install"],
  );
});
