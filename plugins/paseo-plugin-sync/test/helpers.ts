import { pluginKey, settingsKey, type JsonObject, type JsonValue } from "../server/entries";

export function gitPlugin(revision: string, enabled = true): JsonValue {
  return {
    source: { kind: "git", remote: "https://example.com/acme/plugins.git", pluginPath: "plugins/demo" },
    revision,
    enabled,
  };
}

export function registryPlugin(revision: string, enabled = true): JsonValue {
  return {
    source: {
      kind: "npm",
      registry: { url: "https://plugins.example.com", id: "acme/demo" },
      packageName: "paseo-demo",
      pluginPath: ".",
    },
    revision,
    enabled,
  };
}

export function settings(values: JsonObject, version = 1): JsonValue {
  return { version, values };
}

export function snapshot(entries: Record<string, JsonValue>): Map<string, JsonValue> {
  return new Map(Object.entries(entries));
}

export const DEMO = pluginKey("demo");
export const DEMO_SETTINGS = settingsKey("demo", "prefs");
