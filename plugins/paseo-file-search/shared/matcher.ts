import type { SearchOptions } from "./contract";

const MAX_RANGES = 50;

export type Range = [number, number];
export type Matcher = (line: string) => Range[];

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Finds the matched spans in a line: one Git reported, to mark them, or one of a file open in the
 * editor, for the word search keys. Git's `-w` takes letters, digits and `_` as word characters, as
 * `\w` does. A regex JavaScript cannot compile, but Git's PCRE can, gives no spans: the line still
 * shows, unmarked.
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
