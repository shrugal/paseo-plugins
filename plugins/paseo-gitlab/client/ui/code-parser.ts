import { useEffect, useState } from "react";
import { Platform } from "react-native";
import type { HighlightSpan, TokenKind } from "./highlight";
import { findHostModules } from "./metro";

export type CodeParser = (text: string, path: string) => HighlightSpan[] | null;

type Tag = object;

interface HostLanguages {
  getParserForFile(path: string): { parse(text: string): unknown } | null;
}

interface HostHighlight {
  highlightTree(
    tree: unknown,
    highlighter: unknown,
    putStyle: (from: number, to: number, classes: string) => void,
  ): void;
  tagHighlighter(rules: { tag: Tag[]; class: TokenKind }[]): unknown;
  tags: Record<string, Tag | undefined> & { definition: (tag: Tag) => Tag; special: (tag: Tag) => Tag };
}

const hasFunction = (candidate: unknown, name: string) =>
  typeof (candidate as Record<string, unknown> | null)?.[name] === "function";

const KIND_TAGS: [TokenKind, string[]][] = [
  ["comment", ["comment"]],
  ["string", ["string", "regexp", "escape", "url", "link", "character"]],
  ["keyword", ["keyword"]],
  ["number", ["number", "bool", "atom", "literal", "heading", "unit"]],
  ["type", ["typeName", "className", "namespace"]],
  ["annotation", ["meta", "macroName", "annotation"]],
];

function tokenHighlighter(highlight: HostHighlight): unknown {
  const { tags } = highlight;
  const known = (names: string[]) =>
    names.map((name) => tags[name]).filter((tag): tag is Tag => Boolean(tag));
  const rules = KIND_TAGS.map(([kind, names]) => ({ class: kind, tag: known(names) }));
  rules.push(
    { class: "string", tag: known(["string"]).map((tag) => tags.special(tag)) },
    { class: "definition", tag: known(["variableName", "propertyName"]).map((tag) => tags.definition(tag)) },
  );
  return highlight.tagHighlighter(rules.filter((rule) => rule.tag.length > 0));
}

async function findCodeParser(): Promise<CodeParser | null> {
  const found = await findHostModules({
    languages: {
      exportName: "getParserForFile",
      matches: (candidate) => hasFunction(candidate, "getParserForFile"),
    },
    highlight: {
      exportName: "highlightTree",
      matches: (candidate) =>
        hasFunction(candidate, "highlightTree") &&
        hasFunction(candidate, "tagHighlighter") &&
        typeof (candidate as { tags?: unknown }).tags === "object",
    },
  });
  const languages = found.languages as HostLanguages | undefined;
  const highlight = found.highlight as HostHighlight | undefined;
  if (!languages || !highlight) {
    return null;
  }
  const highlighter = tokenHighlighter(highlight);
  return (text, path) => {
    try {
      const parser = languages.getParserForFile(path);
      if (!parser) {
        return null;
      }
      const spans: HighlightSpan[] = [];
      highlight.highlightTree(parser.parse(text), highlighter, (from, to, classes) =>
        spans.push({ from, to, classes }),
      );
      return spans;
    } catch {
      return null;
    }
  };
}

let loading: Promise<CodeParser | null> | null = null;
let loaded: CodeParser | null = null;

function loadCodeParser(): Promise<CodeParser | null> {
  loading ??= findCodeParser()
    .catch(() => null)
    .then((parser) => {
      loaded = parser;
      return parser;
    });
  return loading;
}

export function useCodeParser(): CodeParser | null {
  const [parser, setParser] = useState<CodeParser | null>(() => loaded);
  useEffect(() => {
    if (Platform.OS !== "web" || loaded) {
      return;
    }
    let live = true;
    void loadCodeParser().then((found) => {
      if (live && found) {
        setParser(() => found);
      }
    });
    return () => {
      live = false;
    };
  }, []);
  return parser;
}
