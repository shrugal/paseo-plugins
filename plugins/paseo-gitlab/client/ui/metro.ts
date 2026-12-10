const MODULE_START = /__d\(function\(/g;
const MODULE_ID = /\}\s*,\s*(\d+)\s*,\s*\[[\d,]*\]\s*\);\s*$/;

export interface HostModuleQuery {
  exportName: string;
  matches: (candidate: unknown) => boolean;
}

export function metroModuleIds(script: string, exportName: string): number[] {
  const starts = [...script.matchAll(MODULE_START)].map((match) => match.index ?? 0);
  return starts.flatMap((start, at) => {
    const chunk = script.slice(start, starts[at + 1]);
    const id = chunk.includes(`"${exportName}"`) ? chunk.match(MODULE_ID)?.[1] : undefined;
    return id ? [Number(id)] : [];
  });
}

export async function findHostModules<Key extends string>(
  queries: Record<Key, HostModuleQuery>,
): Promise<Partial<Record<Key, unknown>>> {
  const requireModule = (globalThis as { __r?: (id: number) => unknown }).__r;
  const found: Partial<Record<Key, unknown>> = {};
  if (typeof requireModule !== "function" || typeof document === "undefined") {
    return found;
  }
  const keys = Object.keys(queries) as Key[];
  for (const script of Array.from(document.querySelectorAll<HTMLScriptElement>("script[src]"))) {
    if (keys.every((key) => key in found)) {
      break;
    }
    const url = new URL(script.src, document.baseURI);
    if (url.origin !== location.origin) {
      continue;
    }
    const response = await fetch(url.href);
    if (!response.ok) {
      continue;
    }
    const text = await response.text();
    for (const key of keys.filter((name) => !(name in found))) {
      for (const id of metroModuleIds(text, queries[key].exportName)) {
        let candidate: unknown;
        try {
          candidate = requireModule(id);
        } catch {
          continue;
        }
        if (queries[key].matches(candidate)) {
          found[key] = candidate;
          break;
        }
      }
    }
  }
  return found;
}
