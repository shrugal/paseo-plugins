import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const featureSettings = defineSettings({
  id: "features",
  scope: "host",
  version: 2,
  schema: z.object({
    explorer: z.boolean().default(true),
    agentTools: z.boolean().default(true),
    agentWrites: z.boolean().default(false),
  }),
  migrate: (values, fromVersion) => {
    const previous = (values ?? {}) as { explorer?: boolean };
    return fromVersion < 2 ? { explorer: previous.explorer ?? true } : values;
  },
});

export type FeatureValues = z.infer<typeof featureSettings.schema>;
