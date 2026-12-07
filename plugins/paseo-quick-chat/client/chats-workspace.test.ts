import { describe, expect, it } from "vitest";
import {
  findChatsWorkspace,
  isChatsWorkspace,
  type WorkspaceLister,
  type WorkspaceSummary,
} from "./chats-workspace";

const workspace = (
  id: string,
  directory: string,
  extra: Partial<WorkspaceSummary> = {},
): WorkspaceSummary => ({
  id,
  projectRootPath: directory,
  background: true,
  ...extra,
});

/** A host whose workspace list comes in pages of `pageSize`. */
function host(workspaces: WorkspaceSummary[], pageSize = 2): WorkspaceLister & { requests: number } {
  const api = {
    requests: 0,
    workspaces: {
      async list({ page }: { page: { limit: number; cursor?: string } }) {
        api.requests += 1;
        const start = page.cursor ? Number(page.cursor) : 0;
        const end = start + pageSize;
        return {
          entries: workspaces.slice(start, end),
          pageInfo: {
            hasMore: end < workspaces.length,
            nextCursor: end < workspaces.length ? String(end) : null,
          },
        };
      },
    },
  };
  return api;
}

describe("the Quick chats workspace on another host", () => {
  it("is the hidden workspace in the chats folder, on Linux, macOS and Windows", () => {
    expect(isChatsWorkspace(workspace("a", "/home/alex/.paseo/quick-chat"))).toBe(true);
    expect(isChatsWorkspace(workspace("b", "/Users/alex/.paseo/quick-chat/"))).toBe(true);
    expect(isChatsWorkspace(workspace("c", "C:\\Users\\Alex\\.paseo\\Quick-Chat"))).toBe(true);
  });

  it("is not a visible, archived or merely similar workspace", () => {
    expect(isChatsWorkspace(workspace("a", "/home/alex/.paseo/quick-chat", { background: false }))).toBe(
      false,
    );
    expect(
      isChatsWorkspace(workspace("b", "/home/alex/.paseo/quick-chat", { archivingAt: "2026-12-01" })),
    ).toBe(false);
    expect(isChatsWorkspace(workspace("c", "/home/alex/.paseo/quick-chat-old"))).toBe(false);
    expect(isChatsWorkspace(workspace("d", "/home/alex/code/quick-chat"))).toBe(false);
  });

  it("prefers the workspace directory over the project root", () => {
    const entry = workspace("a", "/home/alex/code/app", {
      workspaceDirectory: "/home/alex/.paseo/quick-chat",
    });
    expect(isChatsWorkspace(entry)).toBe(true);
  });

  it("is found on a later page", async () => {
    const api = host([
      workspace("app", "/home/alex/code/app", { background: false }),
      workspace("other", "/home/alex/code/other", { background: false }),
      workspace("chats", "/home/alex/.paseo/quick-chat"),
    ]);
    expect(await findChatsWorkspace(api)).toBe("chats");
    expect(api.requests).toBe(2);
  });

  it("is null when the host has none", async () => {
    expect(await findChatsWorkspace(host([workspace("app", "/home/alex/code/app")]))).toBe(null);
  });
});
