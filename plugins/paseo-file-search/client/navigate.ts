import type { FileMatches } from "../shared/contract";

/** Letters, digits, `_` and `$`, so a PHP or JavaScript variable keeps its `$`. */
const WORD = /[\p{L}\p{N}_$]/u;
const WHOLE_WORD = /^[\p{L}\p{N}_$]+$/u;

/**
 * The word at `character` in a line, as UTF-16 offsets. A caret right after a word counts as on it.
 * Undefined when neither side is a word character.
 */
export function wordAt(text: string, character: number): { from: number; to: number } | undefined {
  let at = character;
  if (!WORD.test(text[at] ?? "")) {
    if (at > 0 && WORD.test(text[at - 1] ?? "")) at -= 1;
    else return undefined;
  }
  let from = at;
  let to = at + 1;
  while (from > 0 && WORD.test(text[from - 1]!)) from -= 1;
  while (to < text.length && WORD.test(text[to]!)) to += 1;
  return { from, to };
}

/**
 * The word the first word search key selects: the word at the caret, or the whole word around a
 * selection that is part of one. Undefined for a selection that is not inside one word, which is
 * searched as it is.
 */
export function wordToSelect(
  text: string,
  character: number,
  selected: string,
): { from: number; to: number } | undefined {
  const word = wordAt(text, character);
  if (!selected) return word;
  if (!WHOLE_WORD.test(selected) || !word) return undefined;
  return word.from <= character && character + selected.length <= word.to ? word : undefined;
}

/** Whether a query is one word, so searching it as a whole word cannot miss it. */
export const isWord = (query: string) => WHOLE_WORD.test(query);

/** One occurrence in the results, with its columns in the whole line. */
export interface Target {
  path: string;
  /** 1-based. */
  line: number;
  from: number;
  to: number;
}

/** Where the cursor is: a 1-based line and a UTF-16 column. */
export interface Location {
  path: string;
  line: number;
  character: number;
}

/** Every occurrence in a file's lines, as `matcher` finds them. */
export function targetsInLines(
  path: string,
  lines: readonly string[],
  matcher: (line: string) => [number, number][],
): Target[] {
  const targets: Target[] = [];
  lines.forEach((text, index) => {
    for (const [from, to] of matcher(text)) targets.push({ path, line: index + 1, from, to });
  });
  return targets;
}

/** Every marked occurrence, in the order of the results. */
export function targetsOf(files: FileMatches[]): Target[] {
  const targets: Target[] = [];
  for (const file of files) {
    for (const match of file.matches) {
      for (const [from, to] of match.ranges) {
        targets.push({ path: file.path, line: match.line, from: match.offset + from, to: match.offset + to });
      }
    }
  }
  return targets;
}

/** Results come sorted by path, as Git sorts them; a path without results sorts among them the same way. */
function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isAfter(target: Target, at: Location): boolean {
  const order = comparePaths(target.path, at.path);
  if (order !== 0) return order > 0;
  return target.line > at.line || (target.line === at.line && target.from > at.character);
}

/**
 * The occurrence one `step` from the cursor, wrapping around. On an occurrence, or on the line of
 * `current` (a jump selects it, but the file tab may move the cursor to the line's start), it counts
 * from there; elsewhere it takes the next or previous occurrence after the cursor.
 */
export function stepFrom(
  targets: Target[],
  at: Location,
  current: number | null,
  step: 1 | -1,
): number | null {
  if (targets.length === 0) return null;
  const wrap = (index: number) => (index + targets.length) % targets.length;
  const onLine = (target: Target | undefined) => target?.path === at.path && target.line === at.line;
  const containing = targets.findIndex(
    (target) => onLine(target) && target.from <= at.character && at.character <= target.to,
  );
  if (containing !== -1) return wrap(containing + step);
  if (current !== null && onLine(targets[current])) return wrap(current + step);
  const after = targets.findIndex((target) => isAfter(target, at));
  if (step === 1) return after === -1 ? 0 : after;
  return wrap((after === -1 ? targets.length : after) - 1);
}

/** The occurrence the cursor is on, if any. */
export function targetAt(targets: Target[], at: Location): number | null {
  const index = targets.findIndex(
    (target) =>
      target.path === at.path &&
      target.line === at.line &&
      target.from <= at.character &&
      at.character <= target.to,
  );
  return index === -1 ? null : index;
}
