import { defineSettings } from '@getpaseo/plugin';
import { z } from 'zod';

export const CONFIG_FILE = '.paseo/lsp.json';
export const LOCAL_FILE = '.paseo/lsp.local.json';
export const profile = z.object({
  path: z.string().min(1).default('.'),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  languages: z.record(z.string().regex(/^[a-z0-9]+$/), z.string().min(1)).refine(value => Object.keys(value).length > 0, 'Map at least one file extension to a language ID.'),
  initializationOptions: z.record(z.string(), z.unknown()).optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
}).strict();
export type Profile = z.output<typeof profile>;
export type ProfileInput = z.input<typeof profile>;

// The servers of .paseo/lsp.json. An import into the default servers uses the same shape, where null removes a
// server; .paseo/lsp.json ignores null entries.
export const workspaceConfig = z.object({ servers: z.record(z.string().min(1), profile.nullable()) }).strict();

// .paseo/lsp.local.json changes the servers of .paseo/lsp.json, or the default servers, in one checkout. Keys may hold
// * wildcards and end in !. true turns a server on, false or null turns it off, and an object merges into it.
const override = z.union([z.boolean(), z.null(), z.record(z.string(), z.unknown())]);
export const localConfig = z.object({ servers: z.record(z.string().regex(/[^!]/, 'Name a server before the !.'), override) }).strict();
export type LocalOverride = z.output<typeof override>;

// Host-wide default servers for workspaces without a .paseo/lsp.json.
export const defaultServers = defineSettings({
  id: 'defaults',
  scope: 'host',
  version: 1,
  schema: z.object({ servers: z.record(z.string().min(1), profile).default({}) }),
});
export type DefaultServers = z.output<typeof defaultServers.schema>;

// The symbol kinds that the outline and the symbol dialogs hide, kept on each device.
export const symbolFilter = defineSettings({
  id: 'symbol-filter',
  scope: 'device',
  version: 1,
  schema: z.object({ hidden: z.array(z.number().int().min(0)).max(64).default([]) }),
});
