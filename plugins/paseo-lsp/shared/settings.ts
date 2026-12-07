import { defineSettings } from '@getpaseo/plugin';
import { z } from 'zod';

export const CONFIG_FILE = '.paseo/lsp.json';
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

// In .paseo/lsp.json, null turns off the default server of the same name.
export const workspaceConfig = z.object({ servers: z.record(z.string().min(1), profile.nullable()) }).strict();

// Host-wide default servers; each workspace's .paseo/lsp.json replaces them by name.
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
