import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { checkoutDirectory, startHeaderButtons } from "../client/header-buttons";
import { notifyAccountsChanged } from "../client/plugin-client";
import { accountsRpc } from "../shared/contract";

const HOST = "https://gitlab.example.com";

type Workspace = {
  id: string;
  projectKind: string | null;
  projectRootPath: string | null;
  workspaceDirectory?: string;
};
type Update = { kind: "upsert"; workspace: Workspace } | { kind: "remove"; id: string };

function fakeClient(workspaces: Workspace[], gitlabDirectories: Set<string>) {
  const shown = new Set<string>();
  const asked: string[] = [];
  let push: (update: Update) => void = () => {};
  const client = {
    rpc: async (contract: unknown, input: { directory?: string }) => {
      if (contract === accountsRpc) {
        asked.push(input.directory ?? "");
        return {
          hosts: [HOST],
          active: HOST,
          forDirectory: gitlabDirectories.has(input.directory ?? "") ? HOST : null,
        };
      }
      return { connected: false, host: null, error: null };
    },
    addHeaderButton: ({ workspaceId }: { workspaceId: string }) => {
      shown.add(workspaceId);
      return { update() {}, remove: () => shown.delete(workspaceId) };
    },
    paseo: {
      workspaces: {
        subscribe: (handler: (update: Update) => void) => {
          push = handler;
          return () => {};
        },
        list: async () => ({ entries: workspaces }),
      },
    },
  };
  return {
    client: client as unknown as PluginClientContext,
    shown,
    asked,
    push: (update: Update) => push(update),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("GitLab header button", () => {
  it("takes the checkout directory of git workspaces only", () => {
    assert.equal(checkoutDirectory({ id: "a", projectKind: "git", projectRootPath: "/repo" }), "/repo");
    assert.equal(
      checkoutDirectory({ id: "b", projectKind: "git", projectRootPath: "/repo", workspaceDirectory: "/wt" }),
      "/wt",
    );
    assert.equal(checkoutDirectory({ id: "c", projectKind: "non_git", projectRootPath: "/notes" }), null);
    assert.equal(checkoutDirectory({ id: "d", projectKind: null, projectRootPath: null }), null);
  });

  it("appears only in workspaces whose origin is a connected GitLab, and follows account changes", async () => {
    const gitlab = new Set(["/gitlab-repo"]);
    const fake = fakeClient(
      [
        { id: "gl", projectKind: "git", projectRootPath: "/gitlab-repo" },
        { id: "gh", projectKind: "git", projectRootPath: "/github-repo" },
        { id: "notes", projectKind: "directory", projectRootPath: "/notes" },
      ],
      gitlab,
    );
    const stop = startHeaderButtons(fake.client, "GitMerge");
    try {
      await settle();
      assert.deepEqual([...fake.shown], ["gl"]);
      assert.deepEqual(fake.asked.sort(), ["/github-repo", "/gitlab-repo"]);

      fake.push({
        kind: "upsert",
        workspace: { id: "gh", projectKind: "git", projectRootPath: "/github-repo" },
      });
      await settle();
      assert.equal(fake.asked.length, 2);

      gitlab.add("/github-repo");
      notifyAccountsChanged();
      await settle();
      assert.deepEqual([...fake.shown].sort(), ["gh", "gl"]);

      fake.push({ kind: "remove", id: "gl" });
      assert.deepEqual([...fake.shown], ["gh"]);
    } finally {
      stop();
    }
  });
});
