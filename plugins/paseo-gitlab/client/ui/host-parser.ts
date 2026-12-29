import type { HighlightSpan, TokenKind } from "./highlight";

export type CodeParser = (text: string, path: string) => HighlightSpan[] | null;

export interface HostToken {
  text: string;
  style: string | null;
}

export interface HostHighlightEngine {
  highlightCode(code: string, filename: string): HostToken[][];
  isLanguageSupported(filename: string): boolean;
}

const MAX_PARSED_CHARS = 200_000;

const STYLE_KINDS: Record<string, TokenKind> = {
  comment: "comment",
  string: "string",
  regexp: "string",
  escape: "string",
  link: "string",
  keyword: "keyword",
  number: "number",
  literal: "number",
  heading: "number",
  type: "type",
  class: "type",
  meta: "annotation",
  definition: "definition",
  function: "definition",
};

export function parserFrom(engine: HostHighlightEngine): CodeParser {
  return (text, path) => {
    try {
      if (text.length > MAX_PARSED_CHARS || !engine.isLanguageSupported(path)) {
        return null;
      }
      const spans: HighlightSpan[] = [];
      const lines = engine.highlightCode(text, path);
      let at = 0;
      for (const [index, tokens] of lines.entries()) {
        at += index === 0 ? 0 : 1;
        for (const token of tokens) {
          const to = at + token.text.length;
          const kind = token.style ? STYLE_KINDS[token.style] : undefined;
          if (kind) {
            spans.push({ from: at, to, classes: kind });
          }
          at = to;
        }
      }
      return at === text.length ? spans : null;
    } catch {
      return null;
    }
  };
}
