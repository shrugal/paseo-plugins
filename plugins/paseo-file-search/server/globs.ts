/** Brace alternatives one pattern may expand to, so `{a,b}{c,d}…` cannot run away. */
const MAX_EXPANSIONS = 64;

/** Splits on commas that are not inside braces. */
export function splitPatterns(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (char === "{") depth += 1;
    else if (char === "}" && depth > 0) depth -= 1;
    else if (char === "," && depth === 0) {
      parts.push(value.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(value.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** Expands `{a,b}` groups, nested ones included, since Git's globs have no braces. */
export function expandBraces(pattern: string): string[] {
  const open = pattern.indexOf("{");
  if (open === -1) return [pattern];
  let depth = 0;
  const commas: number[] = [];
  for (let index = open; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        if (commas.length === 0) {
          // `{x}` is no alternative: keep it and expand what follows.
          return expandBraces(pattern.slice(index + 1)).map((rest) => pattern.slice(0, index + 1) + rest);
        }
        const head = pattern.slice(0, open);
        const tail = pattern.slice(index + 1);
        const bounds = [open, ...commas, index];
        const options = bounds.slice(1).map((end, at) => pattern.slice(bounds[at] + 1, end));
        const expanded: string[] = [];
        for (const option of options) {
          for (const result of expandBraces(head + option + tail)) {
            expanded.push(result);
            if (expanded.length >= MAX_EXPANSIONS) return expanded;
          }
        }
        return expanded;
      }
    } else if (char === "," && depth === 1) commas.push(index);
  }
  return [pattern];
}

/**
 * Turns a user pattern into Git globs relative to the workspace. A pattern without a leading `/`
 * or `./` matches at any depth, and a pattern that names a folder also matches what it holds.
 */
export function toGlobs(pattern: string): string[] {
  let glob = pattern.replace(/\\/g, "/");
  const anchored = /^\.?\//.test(glob);
  glob = glob.replace(/^\.?\/+/, "");
  if (!glob) return [];
  if (glob.endsWith("/")) glob += "**";
  if (!anchored && !glob.startsWith("**/")) glob = `**/${glob}`;
  return glob.endsWith("/**") ? [glob] : [glob, `${glob}/**`];
}

/** Git pathspecs for the include and exclude fields; none means the whole workspace. */
export function pathspecs(include: string, exclude: string): string[] {
  const globs = (value: string) =>
    splitPatterns(value).flatMap((pattern) => expandBraces(pattern).flatMap(toGlobs));
  return [
    ...globs(include).map((glob) => `:(glob)${glob}`),
    ...globs(exclude).map((glob) => `:(glob,exclude)${glob}`),
  ];
}
