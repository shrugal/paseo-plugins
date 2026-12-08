import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const syncSettings = defineSettings({
  id: "sync",
  scope: "host",
  version: 1,
  schema: z.object({
    enabled: z.boolean().default(true),
    peers: z.enum(["all", "selected"]).default("all"),
    selectedPeers: z.array(z.string()).default([]),
    excludePlugins: z.array(z.string()).default([]),
    excludeSettings: z.array(z.string()).default([]),
    syncSelf: z.boolean().default(false),
  }),
});

export type SyncConfig = z.infer<typeof syncSettings.schema>;

export const DEFAULT_CONFIG: SyncConfig = syncSettings.schema.parse({});

/** The `excludeSettings` rule that keeps all of a plugin's settings on this host, including groups it adds later. */
export function allSettingsRule(pluginId: string): string {
  return `${pluginId}/*`;
}
