import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const PLUGIN_ID = "plugin-sync";

export const stampSchema = z.object({
  time: z.number().int(),
  counter: z.number().int().nonnegative(),
  host: z.string().min(1).max(256),
});

export const entrySchema = z.object({
  key: z.string().min(1).max(512),
  stamp: stampSchema,
  value: z.json(),
});

export const peerSchema = z.object({
  serverId: z.string().min(1).max(256),
  label: z.string().max(256),
});

export const digestSchema = z.record(z.string(), stampSchema);

export const exchangeRpc = defineRpc({
  name: "sync.exchange",
  input: z.object({ from: peerSchema, digest: digestSchema }),
  output: z.object({ digest: digestSchema, entries: z.array(entrySchema) }),
});

export const pushRpc = defineRpc({
  name: "sync.push",
  input: z.object({ from: peerSchema, entries: z.array(entrySchema) }),
  output: z.object({ accepted: z.number().int().nonnegative() }),
});

export const feedSubscription = defineSubscription({
  name: "sync.feed",
  input: z.object({ from: peerSchema }),
  event: z.object({ entries: z.array(entrySchema) }),
});

export const linkStatusSchema = z.object({
  status: z.enum(["online", "connecting", "offline", "error"]),
  detail: z.string().nullable(),
  lastSync: z.number().nullable(),
});

export const hostStatusSchema = z.object({
  registrationId: z.string().nullable(),
  serverId: z.string().nullable(),
  label: z.string(),
  target: z.string().nullable(),
  enabled: z.boolean(),
  connection: z.enum(["online", "connecting", "offline", "error", "disabled"]),
  error: z.string().nullable(),
  lastOnlineAt: z.string().nullable(),
  selected: z.boolean(),
  sync: linkStatusSchema.nullable(),
  linkedFromThere: z.boolean(),
});

export const pluginStatusSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  installed: z.boolean(),
  mode: z.enum(["synced", "excluded", "local"]),
  /** Where it is installed from: a folder, or the store, Git or npm source with its revision. */
  source: z.string().nullable(),
  /** The local folder it runs from, or last ran from. */
  folder: z.string().nullable(),
  /** What a plugin that runs from a folder can go back to. */
  restore: z.enum(["synced", "previous"]).nullable(),
  /** When the other hosts are told that it was uninstalled here. */
  removalAt: z.number().nullable(),
  allSettingsExcluded: z.boolean(),
  settings: z.array(
    z.object({
      id: z.string(),
      excluded: z.boolean(),
      fields: z.array(z.string()),
      allFields: z.array(z.string()),
    }),
  ),
  note: z
    .object({
      text: z.string(),
      tone: z.enum(["busy", "waiting", "error"]),
      retryAt: z.number().nullable(),
    })
    .nullable(),
});

export const activitySchema = z.object({
  time: z.number(),
  text: z.string(),
  tone: z.enum(["info", "good", "warn", "bad"]),
});

export const statusSchema = z.object({
  state: z.enum(["starting", "running", "off", "error"]),
  error: z.string().nullable(),
  self: peerSchema.nullable(),
  canManageHosts: z.boolean(),
  hosts: z.array(hostStatusSchema),
  plugins: z.array(pluginStatusSchema),
  activity: z.array(activitySchema),
});

export const statusSubscription = defineSubscription({
  name: "sync.status",
  input: z.object({}),
  event: statusSchema,
});

export const publishRpc = defineRpc({
  name: "sync.publish",
  input: z.object({}),
  output: z.object({ published: z.number().int().nonnegative() }),
});

export const syncNowRpc = defineRpc({
  name: "sync.now",
  input: z.object({}),
  output: z.object({ ok: z.literal(true) }),
});

export const useFolderRpc = defineRpc({
  name: "plugins.use-folder",
  input: z.object({ pluginId: z.string().min(1).max(256), folder: z.string().trim().min(1).max(4096) }),
  output: z.object({ ok: z.literal(true) }),
});

export const leaveFolderRpc = defineRpc({
  name: "plugins.leave-folder",
  input: z.object({ pluginId: z.string().min(1).max(256) }),
  output: z.object({ ok: z.literal(true) }),
});

export const removalRpc = defineRpc({
  name: "plugins.removal",
  input: z.object({ pluginId: z.string().min(1).max(256), action: z.enum(["send", "undo"]) }),
  output: z.object({ ok: z.literal(true) }),
});

export const hostAddRpc = defineRpc({
  name: "hosts.add",
  input: z.object({
    connection: z.string().trim().min(1).max(4096),
    label: z.string().trim().max(256).optional(),
  }),
  output: z.object({ registrationId: z.string() }),
});

export const hostUpdateRpc = defineRpc({
  name: "hosts.update",
  input: z.object({
    registrationId: z.string().min(1),
    label: z.string().trim().max(256).nullable().optional(),
    enabled: z.boolean().optional(),
  }),
  output: z.object({ ok: z.literal(true) }),
});

export const hostRemoveRpc = defineRpc({
  name: "hosts.remove",
  input: z.object({ registrationId: z.string().min(1) }),
  output: z.object({ ok: z.literal(true) }),
});

export const pairingLinkRpc = defineRpc({
  name: "hosts.pairing-link",
  input: z.object({}),
  output: z.object({ url: z.string(), relayEnabled: z.boolean() }),
});

export type Peer = z.infer<typeof peerSchema>;
export type LinkStatus = z.infer<typeof linkStatusSchema>;
export type HostStatus = z.infer<typeof hostStatusSchema>;
export type PluginStatus = z.infer<typeof pluginStatusSchema>;
export type Activity = z.infer<typeof activitySchema>;
export type SyncStatus = z.infer<typeof statusSchema>;
