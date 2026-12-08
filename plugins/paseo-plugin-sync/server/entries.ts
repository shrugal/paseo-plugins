import { createHash } from "node:crypto";
import { allSettingsRule } from "../shared/settings";
import type { Stamp } from "./clock";

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export interface PluginSource {
  kind: "git" | "npm";
  registry?: { url: string; id: string };
  remote?: string;
  packageName?: string;
  pluginPath: string;
}

export interface PluginValue {
  source: PluginSource;
  revision: string | null;
  enabled: boolean;
}

export interface SettingsValue {
  version: number;
  values: JsonObject;
}

export const REMOVED = { removed: true } as const;

export interface Entry {
  key: string;
  stamp: Stamp;
  value: JsonValue;
}

export type EntryKey =
  { type: "plugin"; pluginId: string } | { type: "settings"; pluginId: string; settingsId: string };

export function pluginKey(pluginId: string): string {
  return `plugin/${pluginId}`;
}

export function settingsKey(pluginId: string, settingsId: string): string {
  return `settings/${pluginId}/${settingsId}`;
}

/** A host's announcement of what it keeps out of sync, so others know who still syncs a plugin. */
export function hostKey(serverId: string): string {
  return `host/${serverId}`;
}

export function hostOf(key: string): string | null {
  return key.startsWith("host/") && key.length > "host/".length ? key.slice("host/".length) : null;
}

/** Whether a host that announced these rules leaves the key out of sync. */
export function excludedBy(rules: readonly string[], key: string): boolean {
  const parsed = parseKey(key);
  if (!parsed || rules.includes(parsed.pluginId)) return true;
  return (
    parsed.type === "settings" &&
    (rules.includes(`${parsed.pluginId}/${parsed.settingsId}`) ||
      rules.includes(allSettingsRule(parsed.pluginId)))
  );
}

export function parseKey(key: string): EntryKey | null {
  const [type, pluginId, ...rest] = key.split("/");
  if (!pluginId) return null;
  if (type === "plugin" && rest.length === 0) return { type, pluginId };
  if (type === "settings" && rest.length > 0 && rest.join("/")) {
    return { type, pluginId, settingsId: rest.join("/") };
  }
  return null;
}

export function isRemoved(value: JsonValue | undefined): boolean {
  return isObject(value) && value.removed === true;
}

export function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function canonicalJson(value: JsonValue): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function hashValue(value: JsonValue): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export interface Exclusions {
  plugins: readonly string[];
  settings: readonly string[];
}

export class Scope {
  private readonly plugins: ReadonlySet<string>;
  private readonly settings: ReadonlySet<string>;
  private readonly keys: ReadonlyMap<string, ReadonlySet<string>>;

  constructor(exclusions: Exclusions, localOnly: Iterable<string> = []) {
    this.plugins = new Set([...exclusions.plugins, ...localOnly]);
    const settings = new Set<string>();
    const keys = new Map<string, Set<string>>();
    for (const rule of exclusions.settings) {
      const dot = rule.indexOf(".");
      if (dot === -1) {
        settings.add(rule);
        continue;
      }
      const group = rule.slice(0, dot);
      const field = rule.slice(dot + 1);
      if (!field) continue;
      keys.set(group, (keys.get(group) ?? new Set()).add(field));
    }
    this.settings = settings;
    this.keys = keys;
  }

  /** The plugins and settings groups (`plugin/*` for all of them) this host keeps out of sync, without single fields. */
  rules(): string[] {
    return [...this.plugins, ...this.settings].sort();
  }

  includes(key: string): boolean {
    const parsed = parseKey(key);
    if (!parsed || this.plugins.has(parsed.pluginId)) return false;
    if (parsed.type === "plugin") return true;
    return (
      !this.keepsAllSettings(parsed.pluginId) && !this.settings.has(`${parsed.pluginId}/${parsed.settingsId}`)
    );
  }

  /** Whether all of the plugin's settings, including groups it adds later, stay on this host. */
  keepsAllSettings(pluginId: string): boolean {
    return this.settings.has(allSettingsRule(pluginId));
  }

  excludedFields(key: string): ReadonlySet<string> {
    const parsed = parseKey(key);
    if (parsed?.type !== "settings") return EMPTY;
    return this.keys.get(`${parsed.pluginId}/${parsed.settingsId}`) ?? EMPTY;
  }

  project(key: string, value: JsonValue): JsonValue {
    const fields = this.excludedFields(key);
    if (fields.size === 0 || !isObject(value) || !isObject(value.values)) return value;
    return { ...value, values: omit(value.values, fields) };
  }

  publish(key: string, local: JsonValue, current: JsonValue | undefined): JsonValue {
    const fields = this.excludedFields(key);
    if (fields.size === 0 || !isObject(local) || !isObject(local.values)) return local;
    const kept = isObject(current) && isObject(current.values) ? pick(current.values, fields) : {};
    return { ...local, values: { ...omit(local.values, fields), ...kept } };
  }

  apply(key: string, remote: JsonValue, local: JsonValue | undefined): JsonValue {
    if (!isObject(remote) || !isObject(remote.values)) return remote;
    const localValues = isObject(local) && isObject(local.values) ? local.values : {};
    const fields = this.excludedFields(key);
    return { ...remote, values: { ...localValues, ...omit(remote.values, fields) } };
  }
}

const EMPTY: ReadonlySet<string> = new Set();

function omit(values: JsonObject, fields: ReadonlySet<string>): JsonObject {
  return Object.fromEntries(Object.entries(values).filter(([field]) => !fields.has(field)));
}

function pick(values: JsonObject, fields: ReadonlySet<string>): JsonObject {
  return Object.fromEntries(Object.entries(values).filter(([field]) => fields.has(field)));
}
