import type { PluginClientContext } from "@getpaseo/plugin/client";
import { openChats } from "../shared/rpc";

export interface ChatsLocation {
  workspaceId: string;
  directory: string;
}

/**
 * The Quick chats workspace and folder, looked up once and shared. A failed lookup isn't
 * remembered, so the next caller tries again.
 */
export function chatsWorkspace(client: Pick<PluginClientContext, "rpc">): () => Promise<ChatsLocation> {
  let pending: Promise<ChatsLocation> | null = null;
  return () => {
    pending ??= client.rpc(openChats, {}).catch((error: unknown) => {
      pending = null;
      throw error;
    });
    return pending;
  };
}

// Paseo runs on Windows too: compare without caring about separators or (there) case.
const norm = (value: string) => value.replace(/[\\/]+/g, "/").replace(/\/$/, "").toLowerCase();

/** Quick chats are the agents anywhere in the chats folder, whichever workspace they're in. */
export function isChat(cwd: string | null | undefined, directory: string): boolean {
  if (!cwd) return false;
  const child = norm(cwd);
  const root = norm(directory);
  return child === root || child.startsWith(`${root}/`);
}

/** Where the server keeps chats on every host: `.paseo/quick-chat` in the home folder. */
const CHATS_FOLDER = "/.paseo/quick-chat";
const MAX_PAGES = 20;

export interface WorkspaceSummary {
  id: string;
  background?: boolean;
  archivingAt?: string | null;
  workspaceDirectory?: string | null;
  projectRootPath: string;
}

/** The part of another host's Paseo API that finds its Quick chats workspace. */
export interface WorkspaceLister {
  workspaces: {
    list(options: {
      filter: { includeBackground: boolean };
      page: { limit: number; cursor?: string };
    }): Promise<{
      entries: readonly WorkspaceSummary[];
      pageInfo: { hasMore: boolean; nextCursor?: string | null };
    }>;
  };
}

/** Whether a workspace is the Quick chats one that the server sets up: hidden, in the chats folder. */
export function isChatsWorkspace(workspace: WorkspaceSummary): boolean {
  if (!workspace.background || workspace.archivingAt) return false;
  return norm(workspace.workspaceDirectory ?? workspace.projectRootPath).endsWith(CHATS_FOLDER);
}

/**
 * The Quick chats workspace on another host, or null when it has none. The plugin's server sets it
 * up there as soon as a Paseo app loads the plugin from that host, so null means Quick Chat isn't
 * installed or running there.
 */
export async function findChatsWorkspace(paseo: WorkspaceLister): Promise<string | null> {
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await paseo.workspaces.list({
      filter: { includeBackground: true },
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
    });
    const found = result.entries.find(isChatsWorkspace);
    if (found) return found.id;
    if (!result.pageInfo.hasMore || !result.pageInfo.nextCursor) break;
    cursor = result.pageInfo.nextCursor;
  }
  return null;
}
