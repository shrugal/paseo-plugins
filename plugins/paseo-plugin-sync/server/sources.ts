import { access, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { PLUGIN_ID } from "../shared/contract";
import type { DaemonClientLike, InstalledPlugin } from "./daemon";
import { isObject, parseKey, pluginKey, type JsonValue, type PluginValue } from "./entries";
import { installReference } from "./plan";
import type { SourceView } from "./ports";
import { pluginSnapshot, settingsSnapshot } from "./snapshot";
import { writeJson } from "./store";

const SELF_RELOAD_MS = 500;
const MANIFEST = "paseo-plugin.json";

interface SourceRecord {
  folder: string;
  /** What the plugin ran before the folder: Paseo's own copy and the settings saved with it. */
  previous: { path: string; settings: Record<string, JsonValue> } | null;
}

/**
 * Points installed plugins at a local folder and back. Paseo keeps the downloaded copy and the settings, because
 * nothing is uninstalled, and lists the plugin as a local one meanwhile.
 */
export class PluginSources {
  private readonly client: DaemonClientLike;
  private readonly settingsDirectory: string;
  private readonly file: string;
  private records: Record<string, SourceRecord> | null = null;

  constructor(client: DaemonClientLike, settingsDirectory: string, file: string) {
    this.client = client;
    this.settingsDirectory = settingsDirectory;
    this.file = file;
  }

  async describe(plugins: readonly InstalledPlugin[]): Promise<Map<string, SourceView>> {
    const records = await this.load();
    const { values } = pluginSnapshot(plugins);
    const views = await Promise.all(
      plugins.map(async (plugin): Promise<[string, SourceView]> => {
        const record = records[plugin.id];
        const value = values.get(pluginKey(plugin.id)) as unknown as PluginValue | undefined;
        if (value) {
          return [
            plugin.id,
            { label: sourceLabel(value), folder: record?.folder ?? null, hasPrevious: false },
          ];
        }
        const hasPrevious = !!record?.previous && (await exists(join(record.previous.path, MANIFEST)));
        return [plugin.id, { label: plugin.path, folder: plugin.path, hasPrevious }];
      }),
    );
    return new Map(views);
  }

  async useFolder(pluginId: string, input: string): Promise<void> {
    const plugin = await this.find(pluginId);
    const folder = await pluginFolder(plugin, input);
    const record = (await this.load())[pluginId];
    const settings = await settingsSnapshot(this.settingsDirectory, [pluginId]);
    const downloaded = pluginSnapshot([plugin]).localOnly.length === 0;
    const previous = downloaded
      ? { path: plugin.path, settings: Object.fromEntries(settings) }
      : (record?.previous ?? null);
    // Saved first: Plugin sync itself is stopped by its own switch.
    await this.save(pluginId, { folder, previous });
    try {
      await this.point(plugin, folder);
    } catch (error) {
      await this.save(pluginId, record);
      await this.point(plugin, plugin.path, settings).catch(() => undefined);
      throw error;
    }
  }

  async usePrevious(pluginId: string): Promise<boolean> {
    const plugin = await this.find(pluginId);
    const record = (await this.load())[pluginId];
    if (!record?.previous || !(await exists(join(record.previous.path, MANIFEST)))) return false;
    try {
      await this.point(plugin, record.previous.path, new Map(Object.entries(record.previous.settings)));
    } catch (error) {
      await this.point(plugin, plugin.path).catch(() => undefined);
      throw error;
    }
    await this.save(pluginId, { folder: record.folder, previous: null });
    return true;
  }

  /** Changes the path in Paseo's config and restarts the plugin from there, with settings that version can read. */
  private async point(
    plugin: InstalledPlugin,
    path: string,
    settings: ReadonlyMap<string, JsonValue> = new Map(),
  ): Promise<void> {
    // The patch replaces the whole plugin list, so it has to follow the read at once.
    const { config } = await this.client.getDaemonConfig();
    const current = config.plugins?.[plugin.id];
    if (!config.plugins || !current) throw new Error(`${plugin.id} is not installed`);
    await this.client.patchDaemonConfig({
      plugins: { ...config.plugins, [plugin.id]: { ...current, path } },
    });
    await this.restoreSettings(plugin.id, settings);
    if (!plugin.enabled) return;
    if (plugin.id !== PLUGIN_ID) {
      await this.client.reloadPlugin(plugin.id);
      return;
    }
    // Paseo stops Plugin sync to reload it, and stopping waits for the work this call is part of. The delay
    // lets the settings screen get its answer first.
    setTimeout(() => void this.client.reloadPlugin(plugin.id).catch(() => undefined), SELF_RELOAD_MS);
  }

  /** Puts back settings that a newer version converted, since an older version cannot read them. */
  private async restoreSettings(pluginId: string, saved: ReadonlyMap<string, JsonValue>): Promise<void> {
    if (saved.size === 0) return;
    const current = await settingsSnapshot(this.settingsDirectory, [pluginId]);
    const converted = [...saved].filter(([key, value]) => versionOf(current.get(key)) > versionOf(value));
    await writeSettingsFiles(this.settingsDirectory, new Map(converted));
  }

  private async find(pluginId: string): Promise<InstalledPlugin> {
    const plugin = (await this.client.listPlugins()).find((candidate) => candidate.id === pluginId);
    if (!plugin) throw new Error(`${pluginId} is not installed`);
    return plugin;
  }

  private async load(): Promise<Record<string, SourceRecord>> {
    this.records ??= await readRecords(this.file);
    return this.records;
  }

  private async save(pluginId: string, record: SourceRecord | undefined): Promise<void> {
    const records = { ...(await this.load()) };
    if (record) records[pluginId] = record;
    else delete records[pluginId];
    await writeJson(this.file, records);
    this.records = records;
  }
}

export async function writeSettingsFiles(
  directory: string,
  settings: ReadonlyMap<string, JsonValue>,
): Promise<void> {
  for (const [key, value] of settings) {
    const parsed = parseKey(key);
    if (parsed?.type !== "settings") continue;
    await writeJson(join(directory, parsed.pluginId, `${parsed.settingsId}.json`), value);
  }
}

/** The folder to run the plugin from, once it is clear that it holds the same plugin. */
async function pluginFolder(plugin: InstalledPlugin, input: string): Promise<string> {
  // Windows' "Copy as path" puts the path in quotes.
  const text = input.trim().replace(/^"(.*)"$/, "$1");
  const expanded = /^~(?=$|[/\\])/.test(text) ? join(homedir(), text.slice(1)) : text;
  if (!isAbsolute(expanded)) throw new Error("Enter the folder's full path on this host");
  const folder = resolve(expanded);
  if (relative(plugin.path, folder) === "") throw new Error("The plugin already runs from this folder");
  const id = await manifestId(folder);
  if (id === null) throw new Error(`There is no plugin in ${folder}: it has no readable ${MANIFEST}`);
  const currentId = await manifestId(plugin.path);
  if (currentId !== null && id !== currentId) {
    throw new Error(`${folder} holds the plugin "${id}", not "${currentId}"`);
  }
  return folder;
}

async function manifestId(folder: string): Promise<string | null> {
  try {
    const manifest = JSON.parse(await readFile(join(folder, MANIFEST), "utf8")) as { id?: unknown } | null;
    return typeof manifest?.id === "string" ? manifest.id : null;
  } catch {
    return null;
  }
}

async function readRecords(file: string): Promise<Record<string, SourceRecord>> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as Record<string, SourceRecord>;
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return {};
    throw error;
  }
}

function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

function versionOf(value: JsonValue | undefined): number {
  return isObject(value) && typeof value.version === "number" ? value.version : 0;
}

function sourceLabel(value: PluginValue): string {
  const revision = value.source.kind === "git" ? value.revision?.slice(0, 8) : value.revision;
  const { source } = installReference(value.source, null);
  return revision ? `${source} · ${revision}` : source;
}
