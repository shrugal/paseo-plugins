import type { LineTokens } from "../shared/contract";

export interface Span {
  text: string;
  /** Index into the file's palette, or -1 for plain text. */
  color: number;
  match: boolean;
}

/**
 * Cuts a result row's text where its syntax color or its match marking changes. `runs` start at the
 * row's first character; without them the row is plain text.
 */
export function buildSpans(
  text: string,
  ranges: [number, number][],
  runs: LineTokens["tokens"] | null,
): Span[] {
  const colors = new Array<number>(text.length).fill(-1);
  const matched = new Array<boolean>(text.length).fill(false);
  let at = 0;
  for (const [length, color] of runs ?? []) {
    colors.fill(color, at, Math.min(at + length, text.length));
    at += length;
  }
  for (const [from, to] of ranges) matched.fill(true, from, Math.min(to, text.length));
  const spans: Span[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const last = spans[spans.length - 1];
    if (last && last.color === colors[index] && last.match === matched[index]) last.text += text[index];
    else spans.push({ text: text[index]!, color: colors[index]!, match: matched[index]! });
  }
  return spans;
}
