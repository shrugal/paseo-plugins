import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  HIGHLIGHT_MAX_SOURCE_BYTES,
  highlightCodeWithBudget,
  isLanguageSupported,
  isSyntaxThemeId,
  resolveSyntaxColors,
  type HighlightToken,
} from "@getpaseo/highlight";
import type { LineRequest, LineTokens } from "../shared/contract";

/** Parsed files kept, most recently used last. */
const CACHE_FILES = 32;

interface Parsed {
  version: string;
  lines: Promise<HighlightToken[][] | null>;
}

const cache = new Map<string, Parsed>();

/** The real path of `relative` when it stays inside `directory`, symbolic links included. */
export async function resolveInside(directory: string, relative: string): Promise<string | null> {
  if (path.isAbsolute(relative)) return null;
  try {
    const [root, file] = await Promise.all([
      realpath(directory),
      realpath(path.resolve(directory, relative)),
    ]);
    return file.startsWith(root + path.sep) ? file : null;
  } catch {
    return null;
  }
}

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * The file's lines as tokens, parsed whole so a line inside a comment, a string or PHP code is
 * colored as Paseo's diffs color it. Null for a large file or one the parser gives up on.
 */
async function parse(file: string, name: string): Promise<HighlightToken[][] | null> {
  const info = await stat(file);
  if (!info.isFile() || info.size > HIGHLIGHT_MAX_SOURCE_BYTES) return null;
  const version = `${info.mtimeMs}:${info.size}`;
  const cached = cache.get(file);
  if (cached?.version === version) {
    cache.delete(file);
    cache.set(file, cached);
    return cached.lines;
  }
  const lines = readFile(file, "utf8")
    .then((text) => highlightCodeWithBudget(text.replace(/\r\n?/g, "\n"), name, { yieldToEventLoop }))
    .catch(() => null);
  cache.delete(file);
  cache.set(file, { version, lines });
  if (cache.size > CACHE_FILES) cache.delete(cache.keys().next().value!);
  return lines;
}

/** Runs of `[length, color]` covering `[from, to)` of a line, adjacent runs of one color merged. */
export function lineRuns(
  tokens: HighlightToken[],
  from: number,
  to: number,
  colorOf: (style: HighlightToken["style"]) => number,
): LineTokens["tokens"] {
  const runs: LineTokens["tokens"] = [];
  let at = 0;
  for (const token of tokens) {
    const start = Math.max(at, from);
    const end = Math.min(at + token.text.length, to);
    at += token.text.length;
    if (end <= start) continue;
    const color = colorOf(token.style);
    const last = runs[runs.length - 1];
    if (last && last[1] === color) last[0] += end - start;
    else runs.push([end - start, color]);
  }
  return runs;
}

export interface HighlightInput {
  path: string;
  lines: LineRequest[];
  theme: string;
  scheme: "light" | "dark";
}

export async function highlight(
  directory: string,
  input: HighlightInput,
): Promise<{ palette: string[]; lines: (LineTokens | null)[] }> {
  const none = { palette: [], lines: input.lines.map(() => null) };
  if (!isLanguageSupported(input.path)) return none;
  const file = await resolveInside(directory, input.path);
  const parsed = file ? await parse(file, input.path).catch(() => null) : null;
  if (!parsed) return none;
  const colors = resolveSyntaxColors(isSyntaxThemeId(input.theme) ? input.theme : "one", input.scheme);
  const palette: string[] = [];
  const indexes = new Map<string, number>();
  const colorOf = (style: HighlightToken["style"]) => {
    if (!style) return -1;
    const color = colors[style];
    let index = indexes.get(color);
    if (index === undefined) {
      index = palette.push(color) - 1;
      indexes.set(color, index);
    }
    return index;
  };
  const lines = input.lines.map(({ line, from, to }) => {
    const tokens = parsed[line - 1];
    if (!tokens) return null;
    const length = tokens.reduce((sum, token) => sum + token.text.length, 0);
    return { length, tokens: lineRuns(tokens, from, to, colorOf) };
  });
  return { palette, lines };
}

/** Forgets parsed files, for the plugin's shutdown. */
export function clearHighlightCache(): void {
  cache.clear();
}
