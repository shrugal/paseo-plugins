import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { PLUGIN_ID } from "../shared/contract";
import { cleanMessage } from "../shared/errors";
import type { DaemonClientLike } from "./daemon";
import { isObject, isRemoved, parseKey, REMOVED, type Entry, type JsonValue, type Scope } from "./entries";
import { planPlugin, type PluginAction } from "./plan";
import { WaitingError, type KeepSettings, type LocalPort, type LocalView } from "./ports";
import { pluginSnapshot, settingsSnapshot } from "./snapshot";
import { PluginSources, writeSettingsFiles } from "./sources";

const EVENTS = ["status.plugin_catalog_changed", "status.plugin_settings_changed"];

export class DaemonLocal implements LocalPort {
  private readonly client: DaemonClientLike;
  private readonly settingsDirectory: string;
  private readonly sources: PluginSources;

  constructor(client: DaemonClientLike, settingsDirectory: string, sourcesFile: string) {
    this.client = client;
    this.settingsDirectory = settingsDirectory;
    this.sources = new PluginSources(client, settingsDirectory, sourcesFile);
  }

  async snapshot(): Promise<LocalView> {
    const plugins = await this.client.listPlugins();
    const { values, installed, localOnly } = pluginSnapshot(plugins);
    for (const [key, value] of await settingsSnapshot(this.settingsDirectory, installed))
      values.set(key, value);
    const names = new Map(plugins.map((plugin) => [plugin.id, plugin.name ?? plugin.id]));
    return { values, installed, localOnly, names, sources: await this.sources.describe(plugins) };
  }

  useFolder(pluginId: string, folder: string): Promise<void> {
    return this.sources.useFolder(pluginId, folder);
  }

  usePrevious(pluginId: string): Promise<boolean> {
    return this.sources.usePrevious(pluginId);
  }

  /** Paseo installs nothing over an existing plugin and deletes the settings of a removed one. */
  async reinstall(pluginId: string, value: JsonValue, keep: KeepSettings): Promise<void> {
    if (pluginId === PLUGIN_ID) throw new Error("Plugin sync cannot reinstall itself");
    const plugin = (await this.client.listPlugins()).find((candidate) => candidate.id === pluginId);
    if (!plugin) throw new Error(`${pluginId} is not installed`);
    const settings = await settingsSnapshot(this.settingsDirectory, [pluginId]);
    const kept = new Map([...settings].filter(([key, stored]) => keep(key, stored)));
    await this.client.removePlugin(pluginId);
    try {
      await writeSettingsFiles(this.settingsDirectory, kept);
      for (const action of planPlugin(pluginId, REMOVED, value)) await this.run(action);
    } catch (error) {
      try {
        await writeSettingsFiles(this.settingsDirectory, settings);
        await this.client.installPluginSource({ source: plugin.path, id: pluginId });
        if (!plugin.enabled) await this.client.disablePlugin(pluginId);
      } catch (rollbackError) {
        throw new Error(
          `${cleanMessage(error)}. Going back to ${plugin.path} failed too: ${cleanMessage(rollbackError)}`,
        );
      }
      throw error;
    }
  }

  async apply(entry: Entry, view: LocalView, scope: Scope): Promise<JsonValue | void> {
    const parsed = parseKey(entry.key);
    if (!parsed) return;
    if (parsed.type === "plugin") {
      const actions = planPlugin(parsed.pluginId, view.values.get(entry.key) ?? REMOVED, entry.value);
      // Removing Plugin sync ends this process, so nothing would install it again.
      if (parsed.pluginId === PLUGIN_ID && actions.some((action) => action.type === "remove")) {
        throw new WaitingError(
          isRemoved(entry.value)
            ? "another host uninstalled it. Plugin sync never uninstalls itself"
            : "another host installed it from a different source. Install it from there by hand to follow",
        );
      }
      for (const action of actions) await this.run(action);
      if (actions.some((action) => action.type === "install" || action.type === "update")) {
        await this.migrateSettings(parsed.pluginId);
      }
      return;
    }
    return this.writeSettings(parsed.pluginId, parsed.settingsId, view.values.get(entry.key), entry, scope);
  }

  watch(onChange: () => void): () => void {
    const events = this.client.observeEvents(EVENTS);
    events.subscribe({ snapshot: () => undefined, update: () => undefined, error: () => undefined });
    const stop = this.client.subscribeRawMessages((message) => {
      if (message.type !== "status") return;
      const status = (message.payload as { status?: unknown } | undefined)?.status;
      if (status === "plugin_catalog_changed" || status === "plugin_settings_changed") onChange();
    });
    return () => {
      stop();
      void events.release().catch(() => undefined);
    };
  }

  private async run(action: PluginAction): Promise<void> {
    const { pluginId } = action;
    if (action.type === "install") {
      await this.client.installPluginSource({
        source: action.source,
        id: pluginId,
        ...(action.ref ? { ref: action.ref } : {}),
      });
    } else if (action.type === "update") {
      const previews = await this.client.previewPluginUpdates({
        pluginId,
        ...(action.selection ? { target: action.selection } : {}),
      });
      const failed = previews.find((preview) => preview.outcome === "error");
      if (failed) throw new Error(failed.error ?? `Could not check ${pluginId} for updates`);
      const proposals = previews.flatMap((preview) => (preview.proposal ? [preview.proposal] : []));
      if (proposals.length === 0) return;
      const results = await this.client.applyPluginUpdates(proposals);
      const error = results.find((result) => result.outcome === "error");
      if (error) throw new Error(error.error ?? `Could not update ${pluginId}`);
    } else if (action.type === "remove") {
      await this.client.removePlugin(pluginId);
    } else if (action.type === "enable") {
      await this.client.enablePlugin(pluginId);
    } else {
      await this.client.disablePlugin(pluginId);
    }
  }

  private async writeSettings(
    pluginId: string,
    settingsId: string,
    local: JsonValue | undefined,
    entry: Entry,
    scope: Scope,
  ): Promise<JsonValue> {
    const target = entry.value;
    if (!isObject(target) || typeof target.version !== "number" || !isObject(target.values)) {
      throw new Error("The settings entry is malformed");
    }
    if (isObject(local) && typeof local.version === "number" && local.version !== target.version) {
      throw new WaitingError(
        `saved with settings version ${target.version}, this host has version ${local.version}`,
      );
    }
    const merged = scope.apply(entry.key, target, local);
    const values = isObject(merged) ? merged.values : target.values;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const read = (await this.client.invokePluginRpc(pluginId, `settings.${settingsId}.read`, {})) as {
        revision?: string;
      };
      const result = (await this.client.invokePluginRpc(pluginId, `settings.${settingsId}.write`, {
        revision: read.revision,
        values,
      })) as { status?: string; error?: string; values?: JsonValue };
      if (result.status === "saved") return { version: target.version, values: result.values ?? values };
      if (result.status === "invalid")
        throw new WaitingError(result.error ?? "the plugin rejected these settings");
    }
    throw new Error("The settings kept changing while saving");
  }

  private async migrateSettings(pluginId: string): Promise<void> {
    const files = await readdir(join(this.settingsDirectory, pluginId)).catch(() => [] as string[]);
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const settingsId = file.slice(0, -".json".length);
      await this.client.invokePluginRpc(pluginId, `settings.${settingsId}.read`, {}).catch(() => undefined);
    }
  }
}
