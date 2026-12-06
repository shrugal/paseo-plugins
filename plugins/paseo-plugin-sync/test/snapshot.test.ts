import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pluginSnapshot, settingsSnapshot } from "../server/snapshot";

let directory = "";

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "plugin-sync-"));
  await mkdir(join(directory, "demo"));
  await writeFile(
    join(directory, "demo", "prefs.json"),
    JSON.stringify({ version: 2, values: { theme: "dark" } }),
  );
  await writeFile(join(directory, "demo", "prefs.json.0b1c.tmp"), "{}");
  await writeFile(join(directory, "demo", "broken.json"), "{not json");
});

after(() => rm(directory, { recursive: true, force: true }));

test("store, Git and npm installs are synced; directory installs stay local", () => {
  const snapshot = pluginSnapshot([
    {
      id: "store",
      enabled: true,
      installation: {
        identity: {
          kind: "npm",
          registry: { url: "https://plugins.example.com", id: "acme/store" },
          packageName: "paseo-store",
          pluginPath: ".",
        },
        currentRevision: "1.0.0",
      },
    },
    {
      id: "git",
      enabled: false,
      installation: {
        identity: { kind: "git", remote: "https://example.com/a/b.git", pluginPath: "plugins/git" },
        currentRevision: "abc",
      },
    },
    { id: "dev", enabled: true, installation: { identity: { kind: "directory" } } },
  ]);
  assert.deepEqual(snapshot.installed, ["store", "git", "dev"]);
  assert.deepEqual(snapshot.localOnly, ["dev"]);
  assert.deepEqual(Object.fromEntries(snapshot.values), {
    "plugin/store": {
      source: {
        kind: "npm",
        registry: { url: "https://plugins.example.com", id: "acme/store" },
        packageName: "paseo-store",
        pluginPath: ".",
      },
      revision: "1.0.0",
      enabled: true,
    },
    "plugin/git": {
      source: { kind: "git", remote: "https://example.com/a/b.git", pluginPath: "plugins/git" },
      revision: "abc",
      enabled: false,
    },
  });
});

test("saved settings are read per group; temporary and broken files are skipped", async () => {
  const values = await settingsSnapshot(directory, ["demo", "absent"]);
  assert.deepEqual(Object.fromEntries(values), {
    "settings/demo/prefs": { version: 2, values: { theme: "dark" } },
  });
});
