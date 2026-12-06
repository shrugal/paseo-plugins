import {
  canonicalJson,
  isObject,
  isRemoved,
  type JsonValue,
  type PluginSource,
  type PluginValue,
} from "./entries";

export type UpdateSelection = { kind: "git"; ref: string } | { kind: "npm"; version: string };

export type PluginAction =
  | { type: "install"; pluginId: string; source: string; ref?: string }
  | { type: "update"; pluginId: string; selection?: UpdateSelection }
  | { type: "remove"; pluginId: string }
  | { type: "enable"; pluginId: string }
  | { type: "disable"; pluginId: string };

export function installReference(
  source: PluginSource,
  revision: string | null,
): { source: string; ref?: string } {
  if (source.registry) return { source: `${new URL(source.registry.url).host}/${source.registry.id}` };
  const suffix = source.pluginPath === "." ? "" : `:${source.pluginPath}`;
  if (source.kind === "npm") {
    const version = revision ? `@${revision}` : "";
    return { source: `npm:${source.packageName}${version}${suffix}` };
  }
  return { source: `git:${source.remote}${suffix}`, ...(revision ? { ref: revision } : {}) };
}

export function updateSelection(source: PluginSource, revision: string | null): UpdateSelection | undefined {
  if (source.registry || !revision) return undefined;
  return source.kind === "npm" ? { kind: "npm", version: revision } : { kind: "git", ref: revision };
}

export function planPlugin(pluginId: string, local: JsonValue, target: JsonValue): PluginAction[] {
  const wanted = asPluginValue(target);
  const current = asPluginValue(local);
  if (!wanted) return current ? [{ type: "remove", pluginId }] : [];
  const install = (): PluginAction[] => [
    { type: "install", pluginId, ...installReference(wanted.source, wanted.revision) },
    ...(wanted.enabled ? [] : [{ type: "disable", pluginId } as const]),
  ];
  if (!current) return install();
  if (canonicalJson(sourceJson(current.source)) !== canonicalJson(sourceJson(wanted.source))) {
    return [{ type: "remove", pluginId }, ...install()];
  }
  const actions: PluginAction[] = [];
  if (wanted.revision && wanted.revision !== current.revision) {
    const selection = updateSelection(wanted.source, wanted.revision);
    actions.push({ type: "update", pluginId, ...(selection ? { selection } : {}) });
  }
  if (wanted.enabled !== current.enabled)
    actions.push({ type: wanted.enabled ? "enable" : "disable", pluginId });
  return actions;
}

function asPluginValue(value: JsonValue): PluginValue | null {
  if (!isObject(value) || isRemoved(value) || !isObject(value.source)) return null;
  return value as unknown as PluginValue;
}

function sourceJson(source: PluginSource): JsonValue {
  return source as unknown as JsonValue;
}
