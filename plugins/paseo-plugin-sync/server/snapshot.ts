import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  isObject,
  pluginKey,
  settingsKey,
  type JsonObject,
  type JsonValue,
  type PluginSource,
  type PluginValue,
} from "./entries";

export interface ListedPlugin {
  id: string;
  enabled: boolean;
  installation?: {
    identity: {
      kind: "directory" | "git" | "npm";
      registry?: { url: string; id: string };
      remote?: string;
      packageName?: string;
      pluginPath?: string;
    };
    currentRevision?: string;
  };
}

export interface PluginSnapshot {
  values: Map<string, JsonValue>;
  installed: string[];
  localOnly: string[];
}

export function pluginSnapshot(plugins: readonly ListedPlugin[]): PluginSnapshot {
  const values = new Map<string, JsonValue>();
  const installed: string[] = [];
  const localOnly: string[] = [];
  for (const plugin of plugins) {
    installed.push(plugin.id);
    const identity = plugin.installation?.identity;
    if (!identity || identity.kind === "directory") {
      localOnly.push(plugin.id);
      continue;
    }
    const source: PluginSource = {
      kind: identity.kind,
      ...(identity.registry ? { registry: { url: identity.registry.url, id: identity.registry.id } } : {}),
      ...(identity.kind === "git" ? { remote: identity.remote } : { packageName: identity.packageName }),
      pluginPath: identity.pluginPath ?? ".",
    };
    const value: PluginValue = {
      source,
      revision: plugin.installation?.currentRevision ?? null,
      enabled: plugin.enabled,
    };
    values.set(pluginKey(plugin.id), value as unknown as JsonValue);
  }
  return { values, installed, localOnly };
}

export async function settingsSnapshot(
  directory: string,
  pluginIds: Iterable<string>,
): Promise<Map<string, JsonValue>> {
  const values = new Map<string, JsonValue>();
  for (const pluginId of pluginIds) {
    const files = await readdir(join(directory, pluginId)).catch(() => [] as string[]);
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const stored = await readStoredSettings(join(directory, pluginId, file));
      if (stored) values.set(settingsKey(pluginId, file.slice(0, -".json".length)), stored);
    }
  }
  return values;
}

async function readStoredSettings(file: string): Promise<JsonObject | null> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as JsonValue;
    if (!isObject(parsed) || typeof parsed.version !== "number" || !isObject(parsed.values)) return null;
    return { version: parsed.version, values: parsed.values };
  } catch {
    return null;
  }
}
