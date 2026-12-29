import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { DaemonClientLike, OwnedSubscriptionLike, RawMessage } from "../server/daemon";
import { REMOVED, Scope, type Entry, type JsonValue } from "../server/entries";
import { DaemonLocal } from "../server/local";
import { WaitingError, type LocalView } from "../server/ports";
import { DEMO, DEMO_SETTINGS, gitPlugin, settings } from "./helpers";

let directory = "";

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "plugin-sync-local-"));
  await mkdir(join(directory, "demo"));
  await writeFile(
    join(directory, "demo", "prefs.json"),
    JSON.stringify({ version: 1, values: { theme: "dark" } }),
  );
});

const sourcesFile = () => join(directory, "sources.json");

after(() => rm(directory, { recursive: true, force: true }));

const everything = new Scope({ plugins: [], settings: [] });

function fakeClient(overrides: Partial<DaemonClientLike> = {}) {
  const calls: unknown[][] = [];
  const record =
    (name: string, result: unknown = undefined) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args]);
      return result;
    };
  const subscription: OwnedSubscriptionLike = {
    ready: Promise.resolve(),
    subscribe: () => () => undefined,
    release: async () => undefined,
  };
  let raw: ((message: RawMessage) => void) | null = null;
  const client = {
    listPlugins: async () => [
      {
        id: "demo",
        name: "Demo",
        enabled: true,
        installation: {
          identity: {
            kind: "git" as const,
            remote: "https://example.com/acme/plugins.git",
            pluginPath: "plugins/demo",
          },
          currentRevision: "r1",
        },
      },
    ],
    installPluginSource: record("install"),
    previewPluginUpdates: async (input: unknown) => {
      calls.push(["preview", input]);
      return [{ id: "demo", outcome: "update", proposal: { id: "demo" } }];
    },
    applyPluginUpdates: async (proposals: unknown[]) => {
      calls.push(["apply", proposals]);
      return [{ id: "demo", outcome: "updated" }];
    },
    removePlugin: record("remove"),
    enablePlugin: record("enable"),
    disablePlugin: record("disable"),
    invokePluginRpc: async (pluginId: string, method: string, input: unknown) => {
      calls.push(["rpc", pluginId, method, input]);
      if (method.endsWith(".read")) return { status: "ready", revision: "rev-1", values: {} };
      return { status: "saved", revision: "rev-2", values: {} };
    },
    observeEvents: (events: string[]) => {
      calls.push(["observeEvents", events]);
      return subscription;
    },
    subscribeRawMessages: (handler: (message: RawMessage) => void) => {
      raw = handler;
      return () => {
        raw = null;
      };
    },
    ...overrides,
  } as unknown as DaemonClientLike;
  return { client, calls, emit: (message: RawMessage) => raw?.(message) };
}

function entry(key: string, value: JsonValue): Entry {
  return { key, stamp: { time: 10, counter: 0, host: "other" }, value };
}

async function view(local: DaemonLocal): Promise<LocalView> {
  return local.snapshot();
}

test("the snapshot holds the plugin, its saved settings and its display name", async () => {
  const { client } = fakeClient();
  const snapshot = await view(new DaemonLocal(client, directory, sourcesFile()));
  assert.deepEqual(snapshot.values.get(DEMO), gitPlugin("r1"));
  assert.deepEqual(snapshot.values.get(DEMO_SETTINGS), settings({ theme: "dark" }));
  assert.equal(snapshot.names.get("demo"), "Demo");
});

test("a new revision is reviewed and applied at exactly that revision, then settings are re-read", async () => {
  const { client, calls } = fakeClient();
  const local = new DaemonLocal(client, directory, sourcesFile());
  await local.apply(entry(DEMO, gitPlugin("r2")), await view(local), everything);
  assert.deepEqual(calls.slice(0, 2), [
    ["preview", { pluginId: "demo", target: { kind: "git", ref: "r2" } }],
    ["apply", [{ id: "demo" }]],
  ]);
  assert.deepEqual(calls[2], ["rpc", "demo", "settings.prefs.read", {}]);
});

test("a failed update is reported", async () => {
  const { client } = fakeClient({
    applyPluginUpdates: async () => [{ id: "demo", outcome: "error", error: "network down" }],
  });
  const local = new DaemonLocal(client, directory, sourcesFile());
  await assert.rejects(
    local.apply(entry(DEMO, gitPlugin("r2")), await view(local), everything),
    /network down/,
  );
});

test("a removal removes the plugin", async () => {
  const { client, calls } = fakeClient();
  const local = new DaemonLocal(client, directory, sourcesFile());
  await local.apply(entry(DEMO, REMOVED), await view(local), everything);
  assert.deepEqual(calls, [["remove", "demo"]]);
});

test("Plugin sync updates itself but never removes itself", async () => {
  const { client, calls } = fakeClient();
  const local = new DaemonLocal(client, directory, sourcesFile());
  const key = "plugin/plugin-sync";
  const view: LocalView = { ...(await local.snapshot()), values: new Map([[key, gitPlugin("r1")]]) };
  const elsewhere = {
    source: { kind: "npm", packageName: "paseo-plugin-sync", pluginPath: "." },
    revision: "1.0.0",
    enabled: true,
  };
  for (const value of [REMOVED, elsewhere]) {
    await assert.rejects(local.apply(entry(key, value), view, everything), WaitingError);
  }
  await assert.rejects(
    local.reinstall("plugin-sync", gitPlugin("r2"), () => true),
    /cannot reinstall itself/,
  );
  assert.equal(calls.length, 0);

  await local.apply(entry(key, gitPlugin("r2")), view, everything);
  assert.deepEqual(
    calls.map(([name]) => name),
    ["preview", "apply"],
  );
});

test("settings are saved through the plugin against its current revision", async () => {
  const { client, calls } = fakeClient();
  const local = new DaemonLocal(client, directory, sourcesFile());
  const stored = await local.apply(
    entry(DEMO_SETTINGS, settings({ theme: "light" })),
    await view(local),
    everything,
  );
  // What the plugin answered with, not what was sent.
  assert.deepEqual(stored, settings({}));
  assert.deepEqual(calls, [
    ["rpc", "demo", "settings.prefs.read", {}],
    ["rpc", "demo", "settings.prefs.write", { revision: "rev-1", values: { theme: "light" } }],
  ]);
});

test("a revision conflict is retried, and a rejection waits", async () => {
  let writes = 0;
  const { client } = fakeClient({
    invokePluginRpc: async (_plugin: string, method: string) => {
      if (method.endsWith(".read")) return { status: "ready", revision: `rev-${writes}` };
      writes += 1;
      return writes === 1 ? { status: "conflict", error: "changed" } : { status: "saved" };
    },
  });
  const local = new DaemonLocal(client, directory, sourcesFile());
  await local.apply(entry(DEMO_SETTINGS, settings({ theme: "light" })), await view(local), everything);
  assert.equal(writes, 2);

  const rejecting = fakeClient({
    invokePluginRpc: async (_plugin: string, method: string) =>
      method.endsWith(".read")
        ? { status: "ready", revision: "r" }
        : { status: "invalid", error: "bad theme" },
  });
  const strict = new DaemonLocal(rejecting.client, directory, sourcesFile());
  await assert.rejects(
    strict.apply(entry(DEMO_SETTINGS, settings({ theme: 7 })), await view(strict), everything),
    (error: unknown) => error instanceof WaitingError && /bad theme/.test(error.message),
  );
});

test("settings from another schema version wait instead of being written", async () => {
  const { client, calls } = fakeClient();
  const local = new DaemonLocal(client, directory, sourcesFile());
  await assert.rejects(
    local.apply(entry(DEMO_SETTINGS, settings({ theme: "light" }, 2)), await view(local), everything),
    WaitingError,
  );
  assert.deepEqual(calls, []);
});

test("plugin and settings change events trigger a scan", async () => {
  const { client, calls, emit } = fakeClient();
  let changes = 0;
  const stop = new DaemonLocal(client, directory, sourcesFile()).watch(() => {
    changes += 1;
  });
  assert.deepEqual(calls, [
    ["observeEvents", ["status.plugin_catalog_changed", "status.plugin_settings_changed"]],
  ]);
  emit({
    type: "status",
    payload: { status: "plugin_settings_changed", pluginId: "demo", settingsId: "prefs" },
  });
  emit({ type: "status", payload: { status: "plugin_catalog_changed", pluginId: "demo" } });
  emit({ type: "status", payload: { status: "daemon_config_changed" } });
  stop();
  emit({ type: "status", payload: { status: "plugin_catalog_changed", pluginId: "demo" } });
  assert.equal(changes, 2);
});
