import { settingsRpc, type PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { watchConnection } from "./client/connection-watch";
import { startHeaderButtons } from "./client/header-buttons";
import {
  BOARD_PANEL_ID,
  DIFF_PANEL_ID,
  ITEM_PANEL_IDS,
  ITEM_PANEL_PARAMS,
  notifyAccountsChanged,
  onAccountsChanged,
  openBoard,
  openExplorerPanel,
  openRepository,
  PANEL_ID,
  REPO_PANEL_ID,
  SETTINGS_ID,
  setExplorerToggle,
  setPluginClient,
} from "./client/plugin-client";
import { BoardPanel } from "./client/ui/board-panel";
import { DiffPanel } from "./client/ui/diff-panel";
import { ItemPanel } from "./client/ui/item-panel";
import { GitLabPanel } from "./client/ui/panel";
import { RepositoryPanel } from "./client/ui/repo-panel";
import { GitLabSettings } from "./client/ui/settings";
import { accountsRpc, attachmentSearchRpc } from "./shared/contract";
import { featureSettings } from "./shared/features";

const ICON = "GitMerge";

const itemPanel = {
  locations: ["workspace"] as const,
  params: ITEM_PANEL_PARAMS,
  identity: ({ item }: { item: string }) => item,
  Component: ItemPanel,
};

function registerExplorer(client: PluginClientContext): PluginCleanup[] {
  return [
    client.addWorkspacePanel({
      id: PANEL_ID,
      title: "GitLab",
      icon: ICON,
      locations: ["explorer", "workspace"],
      Component: GitLabPanel,
    }),
    client.addWorkspacePanel({
      id: DIFF_PANEL_ID,
      title: "MR diff",
      icon: "FileDiff",
      locations: ["workspace"],
      Component: DiffPanel,
    }),
    client.addWorkspacePanel({
      id: REPO_PANEL_ID,
      title: "Repository",
      icon: "FolderGit2",
      locations: ["workspace"],
      Component: RepositoryPanel,
    }),
    client.addWorkspacePanel({
      id: BOARD_PANEL_ID,
      title: "Issue board",
      icon: "Kanban",
      locations: ["workspace"],
      Component: BoardPanel,
    }),
    client.addWorkspacePanel({
      id: ITEM_PANEL_IDS.issue,
      title: "GitLab issue",
      icon: "CircleDot",
      ...itemPanel,
    }),
    client.addWorkspacePanel({
      id: ITEM_PANEL_IDS.mr,
      title: "Merge request",
      icon: "GitMerge",
      ...itemPanel,
    }),
    client.addCommandCenterItem({
      id: "open-gitlab",
      title: "Open GitLab",
      icon: ICON,
      keywords: ["gitlab", "merge request", "mr", "issue", "review"],
      context: "workspace",
      onSelect: (context) => openExplorerPanel(context.workspace.id),
    }),
    client.addCommandCenterItem({
      id: "open-gitlab-repository",
      title: "GitLab repository",
      icon: "FolderGit2",
      keywords: ["gitlab", "repository", "files", "branches", "commits"],
      context: "workspace",
      onSelect: (context) => openRepository(context.workspace.id),
    }),
    client.addCommandCenterItem({
      id: "open-gitlab-board",
      title: "GitLab issue board",
      icon: "Kanban",
      keywords: ["gitlab", "board", "issues", "kanban", "todo"],
      context: "workspace",
      onSelect: (context) => openBoard(context.workspace.id),
    }),
    startHeaderButtons(client, ICON),
    client.addAttachmentSource({
      id: "gitlab",
      title: "GitLab",
      icon: ICON,
      pickerTitle: "Attach from GitLab",
      searchPlaceholder: "!123, #45, a GitLab URL, or words",
      search: attachmentSearchRpc,
    }),
  ];
}

export default function contribute(client: PluginClientContext) {
  setPluginClient(client);
  let explorerRemovers: PluginCleanup[] | null = null;
  let explorerOn: boolean | null = null;
  let connected: boolean | null = null;
  const apply = () => {
    if (explorerOn === null || connected === null) {
      return;
    }
    const enabled = explorerOn && connected;
    if (enabled && !explorerRemovers) {
      explorerRemovers = registerExplorer(client);
    } else if (!enabled && explorerRemovers) {
      for (const remove of explorerRemovers) remove();
      explorerRemovers = null;
    }
  };
  const setExplorerEnabled = (enabled: boolean) => {
    explorerOn = enabled;
    apply();
  };
  setExplorerToggle(setExplorerEnabled);
  const connection = watchConnection({
    readHosts: () => client.rpc(accountsRpc, {}).then((accounts) => accounts.hosts),
    onConnected: (next) => {
      connected = next;
      apply();
    },
    onHostsChanged: notifyAccountsChanged,
  });
  const stopWatchingAccounts = onAccountsChanged(() => void connection.refresh({ announce: false }));
  const removeSettingsScreen = client.addSettingsScreen({
    id: SETTINGS_ID,
    title: "GitLab",
    icon: ICON,
    Component: GitLabSettings,
  });
  client
    .rpc(settingsRpc(featureSettings.id).read, {})
    .then((state) =>
      setExplorerEnabled(
        state.status !== "ready" || (state.values as { explorer?: boolean }).explorer !== false,
      ),
    )
    .catch(() => setExplorerEnabled(true));

  return () => {
    stopWatchingAccounts();
    connection.stop();
    setExplorerEnabled(false);
    setExplorerToggle(null);
    removeSettingsScreen();
    setPluginClient(null);
  };
}
