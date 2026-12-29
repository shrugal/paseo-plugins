import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

/** Results stop here; the summary says so. */
export const MAX_MATCHES = 2000;

export const searchOptionsSchema = z.object({
  query: z.string().min(1).max(1000),
  caseSensitive: z.boolean(),
  wholeWord: z.boolean(),
  regex: z.boolean(),
  /** Comma-separated globs, such as `src, *.{ts,tsx}`. */
  include: z.string().max(2000),
  exclude: z.string().max(2000),
});

export type SearchOptions = z.infer<typeof searchOptionsSchema>;

const offsetSchema = z.number().int().nonnegative();

export const matchSchema = z.object({
  /** 1-based. */
  line: z.number().int().positive(),
  /** The shown part of the line, without its indentation and without the rest of a long line. */
  text: z.string(),
  /** Where `text` starts in the line, in UTF-16 code units. */
  offset: offsetSchema,
  /** The whole line's length, to check highlight tokens against. */
  length: offsetSchema,
  /** Matched spans in `text`, as `[start, end)`. */
  ranges: z.array(z.tuple([offsetSchema, offsetSchema])),
});

export type Match = z.infer<typeof matchSchema>;

export const fileMatchesSchema = z.object({
  /** Relative to the workspace directory, with forward slashes. */
  path: z.string(),
  matches: z.array(matchSchema),
});

export type FileMatches = z.infer<typeof fileMatchesSchema>;

export const searchEventSchema = z.discriminatedUnion("type", [
  /** The search started over; drop what an earlier run of this subscription sent. */
  z.object({ type: z.literal("start") }),
  /** More matches. A file can continue in the next batch. */
  z.object({ type: z.literal("files"), files: z.array(fileMatchesSchema) }),
  z.object({ type: z.literal("done"), truncated: z.boolean(), ms: z.number().nonnegative() }),
  z.object({ type: z.literal("error"), message: z.string() }),
]);

export type SearchEvent = z.infer<typeof searchEventSchema>;

/**
 * What Paseo asks for its own file reads. Without it, Paseo 0.23 keeps both calls to a shared host's
 * owners; older versions ignore it.
 */
const permissions = ["workspace.read"] as const;

/** Releasing the subscription stops the search. */
export const searchStream = defineSubscription({
  name: "search.stream",
  permissions,
  input: searchOptionsSchema.extend({
    workspaceId: z.string().min(1),
    /** Changes to search again with the same options. */
    run: z.number().int().nonnegative(),
  }),
  event: searchEventSchema,
});

export const lineRequestSchema = z.object({
  line: z.number().int().positive(),
  /** The part of the line to return tokens for, as in `Match`. */
  from: offsetSchema,
  to: offsetSchema,
});

export type LineRequest = z.infer<typeof lineRequestSchema>;

export const lineTokensSchema = z.object({
  length: offsetSchema,
  /** `[length, color]` runs from `from`, where `color` indexes `palette` and -1 is plain text. */
  tokens: z.array(z.tuple([z.number().int().positive(), z.number().int().min(-1)])),
});

export type LineTokens = z.infer<typeof lineTokensSchema>;

export const highlightLines = defineRpc({
  name: "highlight.lines",
  permissions,
  input: z.object({
    workspaceId: z.string().min(1),
    path: z.string().min(1).max(4096),
    lines: z.array(lineRequestSchema).max(500),
    /** One of Paseo's syntax themes; an unknown one falls back to Paseo's default. */
    theme: z.string().max(64),
    scheme: z.enum(["light", "dark"]),
  }),
  /** `lines` follows the request; null where the file has no highlighting or changed. */
  output: z.object({ palette: z.array(z.string()), lines: z.array(lineTokensSchema.nullable()) }),
});
