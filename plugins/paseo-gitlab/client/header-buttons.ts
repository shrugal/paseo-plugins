import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginButtonRegistration, PluginClientContext } from "@getpaseo/plugin/client";
import { accountsRpc, authStatusRpc, clientLogRpc, listsRpc, type Lists } from "../shared/contract";
import { onAccountsChanged, PANEL_ID } from "./plugin-client";

const WORKSPACE_PAGE_LIMIT = 200;
const REFRESH_INTERVAL_MS = 60_000;

interface Badge {
  label: string | undefined;
  title: string;
}

export function badgeFor(lists: Lists | null): Badge {
  if (!lists) {
    return { label: undefined, title: "GitLab" };
  }
  const reviews = lists.reviewMergeRequests.length;
  const todos = lists.todos.length;
  const failed = lists.mergeRequests.filter((item) => item.pipelineStatus === "FAILED").length;
  const parts = [
    reviews ? `${reviews} ${reviews === 1 ? "review" : "reviews"}` : null,
    todos ? `${todos} ${todos === 1 ? "to-do" : "to-dos"}` : null,
    failed ? `${failed} failed ${failed === 1 ? "pipeline" : "pipelines"}` : null,
  ].filter(Boolean);
  const waiting = reviews + todos;
  const label =
    [waiting ? String(waiting) : null, failed ? "✕" : null].filter(Boolean).join(" ") || undefined;
  return { label, title: parts.length ? `GitLab — ${parts.join(", ")}` : "GitLab" };
}

interface WorkspaceCheckout {
  id: string;
  projectKind: string;
  projectRootPath: string;
  workspaceDirectory?: string;
}

export function checkoutDirectory(workspace: WorkspaceCheckout): string | null {
  return workspace.projectKind === "git" ? (workspace.workspaceDirectory ?? workspace.projectRootPath) : null;
}

export function startHeaderButtons(client: PluginClientContext, icon: string): PluginCleanup {
  const buttons = new Map<string, PluginButtonRegistration>();
  const directories = new Map<string, string>();
  const gitlabCheckouts = new Map<string, boolean>();
  let badge: Badge = badgeFor(null);
  let stopped = false;

  const report = (message: string) => void client.rpc(clientLogRpc, { message }).catch(() => {});

  function register(workspaceId: string): PluginButtonRegistration {
    return client.addHeaderButton({
      id: "open-gitlab",
      workspaceId,
      button: {
        title: badge.title,
        icon,
        ...(badge.label ? { label: badge.label } : {}),
        behavior: {
          kind: "action",
          onPress: () => client.openPanel(PANEL_ID, { workspaceId, location: "explorer" }),
        },
      },
    });
  }

  function add(workspaceId: string): void {
    if (stopped || buttons.has(workspaceId)) {
      return;
    }
    try {
      buttons.set(workspaceId, register(workspaceId));
    } catch (error) {
      report(`header button for ${workspaceId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function remove(workspaceId: string): void {
    buttons.get(workspaceId)?.remove();
    buttons.delete(workspaceId);
  }

  async function isGitLabCheckout(directory: string): Promise<boolean> {
    const known = gitlabCheckouts.get(directory);
    if (known !== undefined) {
      return known;
    }
    const { forDirectory } = await client.rpc(accountsRpc, { directory });
    gitlabCheckouts.set(directory, forDirectory !== null);
    return forDirectory !== null;
  }

  function place(workspaceId: string, directory: string): void {
    isGitLabCheckout(directory)
      .then((gitlab) => {
        if (stopped || directories.get(workspaceId) !== directory) {
          return;
        }
        if (gitlab) {
          add(workspaceId);
        } else {
          remove(workspaceId);
        }
      })
      .catch((error: unknown) => {
        report(`header button for ${workspaceId}: ${error instanceof Error ? error.message : String(error)}`);
      });
  }

  function track(workspace: WorkspaceCheckout): void {
    const directory = checkoutDirectory(workspace);
    if (!directory) {
      directories.delete(workspace.id);
      remove(workspace.id);
      return;
    }
    directories.set(workspace.id, directory);
    place(workspace.id, directory);
  }

  function forget(workspaceId: string): void {
    directories.delete(workspaceId);
    remove(workspaceId);
  }

  function applyBadge(next: Badge): void {
    const hadLabel = badge.label !== undefined;
    badge = next;
    for (const [workspaceId, button] of buttons) {
      if (hadLabel && !next.label) {
        button.remove();
        buttons.set(workspaceId, register(workspaceId));
      } else {
        button.update({ title: next.title, ...(next.label ? { label: next.label } : {}) });
      }
    }
  }

  async function refresh(): Promise<void> {
    try {
      const status = await client.rpc(authStatusRpc, {});
      applyBadge(badgeFor(status.connected ? await client.rpc(listsRpc, {}) : null));
    } catch (error) {
      console.error("[paseo-gitlab] Could not refresh the header badge:", error);
    }
  }

  const unsubscribe = client.paseo.workspaces.subscribe((update) => {
    if (update.kind === "upsert") {
      track(update.workspace);
    } else {
      forget(update.id);
    }
  });
  const stopWatchingAccounts = onAccountsChanged(() => {
    gitlabCheckouts.clear();
    for (const [workspaceId, directory] of directories) {
      place(workspaceId, directory);
    }
  });

  void client.paseo.workspaces
    .list({ page: { limit: WORKSPACE_PAGE_LIMIT }, subscribe: {} })
    .then((result) => {
      for (const workspace of result.entries) {
        track(workspace);
      }
    })
    .catch((error: unknown) => {
      report(
        `header buttons: listing workspaces failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });

  void refresh();
  const timer = setInterval(() => void refresh(), REFRESH_INTERVAL_MS);

  return () => {
    stopped = true;
    clearInterval(timer);
    unsubscribe();
    stopWatchingAccounts();
    for (const button of buttons.values()) {
      button.remove();
    }
    buttons.clear();
  };
}
