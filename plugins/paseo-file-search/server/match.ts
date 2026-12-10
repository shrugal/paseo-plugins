import type { Match } from "../shared/contract";
import type { Range } from "../shared/matcher";

/** Lines longer than this show a window around their first match. */
export const MAX_SHOWN = 240;
/** Characters kept before the first match when a window starts mid-line. */
const LEAD = 32;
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
