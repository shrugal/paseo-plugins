import type { FileMatches, Match } from "../shared/contract";

/** Adds a streamed batch. Git reports a file's lines together, so a file can only continue the last one. */
export function appendFiles(files: FileMatches[], batch: FileMatches[]): FileMatches[] {
  const next = files.slice();
  for (const file of batch) {
    const last = next[next.length - 1];
    if (last?.path === file.path)
      next[next.length - 1] = { path: last.path, matches: [...last.matches, ...file.matches] };
    else next.push(file);
  }
  return next;
}

export type Row =
  | { kind: "file"; file: FileMatches; collapsed: boolean }
  | { kind: "match"; file: FileMatches; match: Match };

/** One row per file, followed by its matches unless it is collapsed. */
export function resultRows(files: FileMatches[], collapsed: ReadonlySet<string>): Row[] {
  const rows: Row[] = [];
  for (const file of files) {
    const isCollapsed = collapsed.has(file.path);
    rows.push({ kind: "file", file, collapsed: isCollapsed });
    if (!isCollapsed) for (const match of file.matches) rows.push({ kind: "match", file, match });
  }
  return rows;
}

export function countMatches(files: FileMatches[]): number {
  return files.reduce((sum, file) => sum + file.matches.length, 0);
}

/** `src/app/main.ts` as `["main.ts", "src/app"]`. */
export function splitPath(path: string): [name: string, folder: string] {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? [path, ""] : [path.slice(slash + 1), path.slice(0, slash)];
}

/** `1 result`, `2,000 results`. */
export function plural(count: number, word: string): string {
  return `${count.toLocaleString("en-US")} ${word}${count === 1 ? "" : "s"}`;
}
