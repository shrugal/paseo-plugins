import { realpathSync } from "node:fs";
import path from "node:path";
import type { PluginArchiveWarning } from "@getpaseo/plugin/server";
import { isInside } from "../shared/paths";

export interface ArchiveWorkspace {
  id: string;
  workspaceDirectory?: string;
  /** set only for worktrees Paseo made: the name of their root folder */
  worktreeSlug?: string;
}

/** The worktree's root folder; the workspace may be opened on a folder inside it. */
function worktreeRoot({ workspaceDirectory, worktreeSlug }: ArchiveWorkspace): string | null {
  if (!workspaceDirectory || !worktreeSlug) return null;
  for (let dir = workspaceDirectory; ; dir = path.dirname(dir)) {
    if (path.basename(dir) === worktreeSlug) return dir;
    if (path.dirname(dir) === dir) return null;
  }
}

/**
 * The folder Paseo deletes when it archives this workspace, or null when it keeps it: it only
 * deletes worktrees it made, and not while another workspace is open in there. Archiving several
 * workspaces of one worktree at once does delete it, but the hook isn't told about the others.
 */
export function deletedFolder(id: string, workspaces: ArchiveWorkspace[]): string | null {
  const workspace = workspaces.find((w) => w.id === id);
  const root = workspace ? worktreeRoot(workspace) : null;
  if (!root) return null;
  const shared = workspaces.some(
    (w) => w.id !== id && w.workspaceDirectory && isInside(root, w.workspaceDirectory),
  );
  return shared ? null : root;
}

export interface RunningContainer {
  project: string;
  workingDir: string;
}

/** The folder with links followed, or as given when it's gone. */
export function realPath(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

/** One warning per Compose project with running containers that were started from `folder`. */
export function runningProjectWarnings(
  folder: string,
  containers: RunningContainer[],
  // Compose may have recorded the folder through a link, or the workspace may be opened through one
  resolve: (dir: string) => string = realPath,
): PluginArchiveWarning[] {
  const root = resolve(folder);
  const projects = new Map<string, number>();
  for (const c of containers)
    if (c.project && c.workingDir && isInside(root, resolve(c.workingDir)))
      projects.set(c.project, (projects.get(c.project) ?? 0) + 1);
  return [...projects].map(([name, n]) => ({
    code: "compose.running",
    message: `The Docker Compose project ${name} was started from this worktree and still has ${n} running container${n === 1 ? "" : "s"}. ${n === 1 ? "It keeps" : "They keep"} running after the folder is deleted.`,
  }));
}
