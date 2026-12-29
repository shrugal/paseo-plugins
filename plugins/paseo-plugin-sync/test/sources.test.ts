import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { DaemonClientLike, InstalledPlugin } from "../server/daemon";
import { DaemonLocal } from "../server/local";
import { DEMO, DEMO_SETTINGS, gitPlugin, settings } from "./helpers";

let home = "";
let managed = "";
let folder = "";

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "plugin-sync-sources-"));
  managed = await plugin("managed", "demo");
  folder = await plugin("folder", "demo");
  await saveSettings(1, { theme: "dark" });
});

afterEach(() => rm(home, { recursive: true, force: true }));

async function plugin(name: string, id: string): Promise<string> {
  const directory = join(home, name);
  await mkdir(directory);
  await writeFile(join(directory, "paseo-plugin.json"), JSON.stringify({ id }));
  return directory;
}

const settingsFile = () => join(home, "settings", "demo", "prefs.json");

async function saveSettings(version: number, values: Record<string, string>): Promise<void> {
  await mkdir(join(home, "settings", "demo"), { recursive: true });
  await writeFile(settingsFile(), JSON.stringify({ version, values }));
}

async function storedSettings(): Promise<unknown> {
  return JSON.parse(await readFile(settingsFile(), "utf8"));
}

/** A daemon that, like Paseo, lists a plugin whose path left its download without a source. */
function daemon(path = managed, id = "demo") {
  const state = {
    plugins: {
      other: { source: "directory", path: "/other", enabled: true },
      [id]: { source: "directory", path, enabled: true, required: true },
    } as Record<string, { source: string; path: string; enabled: boolean; required?: boolean }>,
    calls: [] as string[],
    failReload: null as string | null,
    failInstall: false,
    onReload: async () => undefined as void,
  };
  const client = {
    listPlugins: async (): Promise<InstalledPlugin[]> =>
      Object.entries(state.plugins).map(([pluginId, source]) => ({
        id: pluginId,
        path: source.path,
        enabled: source.enabled,
        ...(source.path === managed
          ? {
              installation: {
                identity: {
                  kind: "git" as const,
                  remote: "https://example.com/acme/plugins.git",
                  pluginPath: "plugins/demo",
                },
                currentRevision: "r1",
              },
            }
          : {}),
      })),
    getDaemonConfig: async () => ({ config: { plugins: structuredClone(state.plugins) } }),
    patchDaemonConfig: async (patch: { plugins: typeof state.plugins }) => {
      state.plugins = patch.plugins;
    },
    reloadPlugin: async (pluginId: string) => {
      state.calls.push(`reload ${pluginId}`);
      await state.onReload();
      if (state.plugins[pluginId]?.path === state.failReload) throw new Error("does not start");
    },
    removePlugin: async (pluginId: string) => {
      state.calls.push(`remove ${pluginId}`);
      delete state.plugins[pluginId];
      await rm(join(home, "settings", pluginId), { recursive: true, force: true });
    },
    installPluginSource: async ({ source, id: pluginId }: { source: string; id: string }) => {
      state.calls.push(`install ${source}`);
      if (state.failInstall && source.startsWith("git:")) throw new Error("fetch failed");
      state.plugins[pluginId] = {
        source: "directory",
        path: source.startsWith("git:") ? managed : source,
        enabled: true,
      };
    },
    disablePlugin: async (pluginId: string) => {
      state.calls.push(`disable ${pluginId}`);
    },
  } as unknown as DaemonClientLike;
  return { state, local: () => new DaemonLocal(client, join(home, "settings"), join(home, "sources.json")) };
}

test("a plugin runs from a folder and goes back without being uninstalled, also after a restart", async () => {
  const { state, local } = daemon();
  await local().useFolder("demo", `"${folder}"`);
  assert.deepEqual(state.plugins.demo, { source: "directory", path: folder, enabled: true, required: true });
  assert.ok(state.plugins.other);
  let view = await local().snapshot();
  assert.deepEqual(view.localOnly, ["other", "demo"]);
  assert.deepEqual(view.sources.get("demo"), { label: folder, folder, hasPrevious: true });

  assert.equal(await local().usePrevious("demo"), true);
  assert.equal(state.plugins.demo?.path, managed);
  assert.deepEqual(state.calls, ["reload demo", "reload demo"]);
  assert.deepEqual(await storedSettings(), settings({ theme: "dark" }));
  view = await local().snapshot();
  assert.deepEqual(view.values.get(DEMO), gitPlugin("r1"));
  assert.deepEqual(view.sources.get("demo"), {
    label: "git:https://example.com/acme/plugins.git:plugins/demo · r1",
    folder,
    hasPrevious: false,
  });
});

test("going back restores settings the folder's version converted, and keeps others changed meanwhile", async () => {
  const { local } = daemon();
  await local().useFolder("demo", folder);
  await saveSettings(1, { theme: "light" });
  await local().usePrevious("demo");
  assert.deepEqual(await storedSettings(), settings({ theme: "light" }));

  await local().useFolder("demo", folder);
  await saveSettings(2, { colors: "dark" });
  await local().usePrevious("demo");
  assert.deepEqual(await storedSettings(), settings({ theme: "light" }));
});

test("moving on to another folder still goes back to the downloaded version", async () => {
  const { state, local } = daemon();
  const second = await plugin("second", "demo");
  await local().useFolder("demo", folder);
  await local().useFolder("demo", second);
  assert.equal(state.plugins.demo?.path, second);
  await local().usePrevious("demo");
  assert.equal(state.plugins.demo?.path, managed);
});

test("a folder whose version does not start is left again, with the settings as they were", async () => {
  const { state, local } = daemon();
  state.failReload = folder;
  state.onReload = async () => {
    if (state.plugins.demo?.path === folder) await saveSettings(2, { colors: "dark" });
  };
  await assert.rejects(local().useFolder("demo", folder), /does not start/);
  assert.equal(state.plugins.demo?.path, managed);
  assert.deepEqual(state.calls, ["reload demo", "reload demo"]);
  assert.deepEqual(await storedSettings(), settings({ theme: "dark" }));
  assert.equal((await local().snapshot()).sources.get("demo")?.folder, null);
});

test("a folder without this plugin is refused before anything changes", async () => {
  const { state, local } = daemon();
  const wrong = await plugin("wrong", "another");
  await assert.rejects(local().useFolder("demo", "plugins/demo"), /full path/);
  await assert.rejects(local().useFolder("demo", join(home, "missing")), /no plugin/);
  await assert.rejects(local().useFolder("demo", wrong), /holds the plugin "another", not "demo"/);
  await assert.rejects(local().useFolder("demo", managed), /already runs/);
  assert.equal(state.plugins.demo?.path, managed);
  assert.deepEqual(state.calls, []);
});

test("without a downloaded version on disk there is nothing to point back to", async () => {
  const { state, local } = daemon();
  await local().useFolder("demo", folder);
  await rm(managed, { recursive: true });
  assert.equal((await local().snapshot()).sources.get("demo")?.hasPrevious, false);
  assert.equal(await local().usePrevious("demo"), false);
  assert.equal(state.plugins.demo?.path, folder);
});

test("a plugin installed from a folder is replaced, keeping only the settings it may", async () => {
  const { state, local } = daemon(folder);
  await local().reinstall("demo", gitPlugin("r1", false), (key) => key === DEMO_SETTINGS);
  assert.deepEqual(state.calls, [
    "remove demo",
    "install git:https://example.com/acme/plugins.git:plugins/demo",
    "disable demo",
  ]);
  assert.deepEqual(await storedSettings(), settings({ theme: "dark" }));
});

test("a replacement that cannot be downloaded puts the folder and its settings back", async () => {
  const { state, local } = daemon(folder);
  state.failInstall = true;
  await assert.rejects(
    local().reinstall("demo", gitPlugin("r1"), () => false),
    /fetch failed/,
  );
  assert.equal(state.plugins.demo?.path, folder);
  assert.deepEqual(await storedSettings(), settings({ theme: "dark" }));
});

test("Plugin sync does not wait for its own reload, which would wait for it", async () => {
  const own = await plugin("own", "demo");
  const { state, local } = daemon(managed, "plugin-sync");
  state.onReload = () => new Promise(() => undefined);
  await local().useFolder("plugin-sync", own);
  assert.equal(state.plugins["plugin-sync"]?.path, own);
  assert.deepEqual(state.calls, []);
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.deepEqual(state.calls, ["reload plugin-sync"]);
});
