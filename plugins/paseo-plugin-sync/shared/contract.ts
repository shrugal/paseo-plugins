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

export const peerStatusSchema = z.object({
  serverId: z.string(),
  label: z.string(),
  direction: z.enum(["outgoing", "incoming"]),
  status: z.enum(["online", "connecting", "offline", "error"]),
  detail: z.string().nullable(),
  lastSync: z.number().nullable(),
});

export const pluginStatusSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  installed: z.boolean(),
  mode: z.enum(["synced", "excluded", "local"]),
  settings: z.array(z.object({ id: z.string(), excluded: z.boolean(), fields: z.array(z.string()) })),
  waiting: z.string().nullable(),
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
  peers: z.array(peerStatusSchema),
  hosts: z.array(z.object({ serverId: z.string(), label: z.string(), selected: z.boolean() })),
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

export type Peer = z.infer<typeof peerSchema>;
export type PeerStatus = z.infer<typeof peerStatusSchema>;
export type PluginStatus = z.infer<typeof pluginStatusSchema>;
export type Activity = z.infer<typeof activitySchema>;
export type SyncStatus = z.infer<typeof statusSchema>;
