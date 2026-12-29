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

/** The results as one row per file, or as a tree of their folders. */
export type View = "list" | "tree";

/** What the expand button last opened: every row, the rows of the top level, or none. */
export type Level = "all" | "first" | "none";

export interface Expansion {
  level: Level;
  /** The rows opened or closed by hand since, which show the other way. */
  toggled: ReadonlySet<string>;
}

export const EXPANDED: Expansion = { level: "all", toggled: new Set() };

export type Row =
  | {
      kind: "folder";
      key: string;
      path: string;
      /** The folder's name, or the names of a chain of folders that hold only the next one. */
      label: string;
      depth: number;
      count: number;
      collapsed: boolean;
    }
  | {
      kind: "file";
      key: string;
      file: FileMatches;
      depth: number;
      collapsed: boolean;
      /** The folder to show beside the name: the list has no folder rows. */
      folder: string;
    }
  | { kind: "match"; key: string; file: FileMatches; match: Match; depth: number };

function isCollapsed(expansion: Expansion, key: string, depth: number): boolean {
  const closed = expansion.level === "none" || (expansion.level === "first" && depth > 0);
  return closed !== expansion.toggled.has(key);
}

/** Opens a row that is closed, or closes one that is open. */
export function toggleRow(expansion: Expansion, key: string): Expansion {
  const toggled = new Set(expansion.toggled);
  if (!toggled.delete(key)) toggled.add(key);
  return { level: expansion.level, toggled };
}

/**
 * Where the expand button goes next: in a tree with folders from all rows to the top level to none,
 * elsewhere between all and none, as the top level holds every row there.
 */
export function nextLevel(level: Level, view: View, files: FileMatches[]): Level {
  const nested = view === "tree" && files.some((file) => file.path.includes("/"));
  if (!nested) return level === "none" ? "all" : "none";
  return level === "all" ? "first" : level === "first" ? "none" : "all";
}

interface Folder {
  name: string;
  path: string;
  folders: Map<string, Folder>;
  files: FileMatches[];
  count: number;
}

function folderTree(files: FileMatches[]): Folder {
  const root: Folder = { name: "", path: "", folders: new Map(), files: [], count: 0 };
  for (const file of files) {
    const names = file.path.split("/");
    names.pop();
    let folder = root;
    for (const name of names) {
      let next = folder.folders.get(name);
      if (!next) {
        const path = folder.path ? `${folder.path}/${name}` : name;
        next = { name, path, folders: new Map(), files: [], count: 0 };
        folder.folders.set(name, next);
      }
      next.count += file.matches.length;
      folder = next;
    }
    folder.files.push(file);
  }
  return root;
}

/** The rows to show: files and their matches, under their folders in the tree, as far as they are open. */
export function resultRows(files: FileMatches[], view: View, expansion: Expansion): Row[] {
  const rows: Row[] = [];
  const addFile = (file: FileMatches, depth: number, folder: string) => {
    const key = `f:${file.path}`;
    const collapsed = isCollapsed(expansion, key, depth);
    rows.push({ kind: "file", key, file, depth, collapsed, folder });
    if (collapsed) return;
    for (const match of file.matches)
      rows.push({ kind: "match", key: `m:${file.path}:${match.line}`, file, match, depth: depth + 1 });
  };
  if (view === "list") {
    for (const file of files) addFile(file, 0, splitPath(file.path)[1]);
    return rows;
  }
  // Folders come before files, each in the order Git reported them.
  const addFolder = (parent: Folder, depth: number) => {
    for (const child of parent.folders.values()) {
      let folder = child;
      let label = folder.name;
      while (folder.files.length === 0 && folder.folders.size === 1) {
        folder = folder.folders.values().next().value!;
        label += `/${folder.name}`;
      }
      const key = `d:${folder.path}`;
      const collapsed = isCollapsed(expansion, key, depth);
      rows.push({ kind: "folder", key, path: folder.path, label, depth, count: folder.count, collapsed });
      if (!collapsed) addFolder(folder, depth + 1);
    }
    for (const file of parent.files) addFile(file, depth, "");
  };
  addFolder(folderTree(files), 0);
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

/** Paseo's default code font size, for versions before 0.22, which do not pass the chosen one. */
export const DEFAULT_CODE_SIZE = 12;

/** Each row's fixed height, which the list's layout relies on. Match rows grow with the code font size. */
export function rowHeight(row: Pick<Row, "kind">, compact: boolean, codeSize: number): number {
  if (row.kind !== "match") return compact ? 40 : 29;
  const line = Math.round(codeSize * 1.5);
  return compact ? Math.max(36, line + 12) : Math.max(22, line + 4);
}
