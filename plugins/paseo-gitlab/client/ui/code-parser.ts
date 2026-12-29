import { useEffect, useState } from "react";
import { Platform } from "react-native";
import { parserFrom, type CodeParser, type HostHighlightEngine } from "./host-parser";
import { findHostModules } from "./metro";

interface HostHighlightLoader {
  ensureLoaded(): Promise<HostHighlightEngine | null>;
}

const hasFunction = (candidate: unknown, name: string) =>
  typeof (candidate as Record<string, unknown> | null | undefined)?.[name] === "function";

const loaderIn = (candidate: unknown) =>
  (candidate as { highlightEngineLoader?: unknown } | null | undefined)?.highlightEngineLoader;

async function findHostLoader(): Promise<HostHighlightLoader | null> {
  const { highlighter } = await findHostModules({
    highlighter: {
      exportName: "highlightEngineLoader",
      matches: (candidate) => hasFunction(loaderIn(candidate), "ensureLoaded"),
    },
  });
  return (loaderIn(highlighter) as HostHighlightLoader | undefined) ?? null;
}

let hostLoader: Promise<HostHighlightLoader | null> | null = null;
let loaded: CodeParser | null = null;

async function loadCodeParser(): Promise<CodeParser | null> {
  hostLoader ??= findHostLoader().catch(() => {
    hostLoader = null;
    return null;
  });
  const engine = await (await hostLoader)?.ensureLoaded();
  if (engine && hasFunction(engine, "highlightCode") && hasFunction(engine, "isLanguageSupported")) {
    loaded ??= parserFrom(engine);
  }
  return loaded;
}

export function useCodeParser(): CodeParser | null {
  const [parser, setParser] = useState<CodeParser | null>(() => loaded);
  useEffect(() => {
    if (Platform.OS !== "web" || loaded) {
      return;
    }
    let live = true;
    void loadCodeParser()
      .catch(() => null)
      .then((found) => {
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
