import type { Match, SearchOptions } from "../shared/contract";

/** Lines longer than this show a window around their first match. */
export const MAX_SHOWN = 240;
/** Characters kept before the first match when a window starts mid-line. */
const LEAD = 32;
const MAX_RANGES = 50;

export type Range = [number, number];
export type Matcher = (line: string) => Range[];

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Finds the matched spans in a line Git reported, to mark them. Git's `-w` takes letters, digits and
 * `_` as word characters, as `\w` does. A regex JavaScript cannot compile, but Git's PCRE can, gives
 * no spans: the line still shows, unmarked.
 */
export function createMatcher(options: SearchOptions): Matcher {
  let source = options.regex ? options.query : escapeRegExp(options.query);
  if (options.wholeWord) source = `(?<!\\w)(?:${source})(?!\\w)`;
  let pattern: RegExp;
  try {
    pattern = new RegExp(source, options.caseSensitive ? "g" : "gi");
  } catch {
    return () => [];
  }
  return (line) => {
    const ranges: Range[] = [];
    pattern.lastIndex = 0;
    for (let found = pattern.exec(line); found; found = pattern.exec(line)) {
      if (found[0].length === 0) {
        pattern.lastIndex += 1;
        continue;
      }
      ranges.push([found.index, found.index + found[0].length]);
      if (ranges.length >= MAX_RANGES) break;
    }
    return ranges;
  };
}

const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** Cuts a line down to what a result row shows, keeping the spans that fall inside. */
export function showLine(lineNumber: number, line: string, ranges: Range[]): Match {
  const first = ranges[0]?.[0] ?? 0;
  // Drop the indentation, unless a match starts inside it.
  let start = Math.min(line.length - line.trimStart().length, first);
  if (line.length - start > MAX_SHOWN && first - start > LEAD) start = first - LEAD;
  let end = Math.min(line.length, start + MAX_SHOWN);
  if (start > 0 && isLowSurrogate(line.charCodeAt(start))) start -= 1;
  if (end < line.length && isLowSurrogate(line.charCodeAt(end))) end -= 1;
  return {
    line: lineNumber,
    text: line.slice(start, end),
    offset: start,
    length: line.length,
    ranges: ranges
      .filter(([from, to]) => to > start && from < end)
      .map(([from, to]): Range => [Math.max(from, start) - start, Math.min(to, end) - start]),
  };
}
