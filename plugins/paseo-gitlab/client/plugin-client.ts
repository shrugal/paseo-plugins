import type { PluginClientContext } from "@getpaseo/plugin/client";
import { z } from "zod";
import type { ItemRef } from "../shared/contract";
import { setDiffTarget } from "./diff-target";
import { itemKey } from "./item-key";

let current: PluginClientContext | null = null;

export function setPluginClient(client: PluginClientContext | null): void {
  current = client;
}

let explorerToggle: ((enabled: boolean) => void) | null = null;

export function setExplorerToggle(toggle: ((enabled: boolean) => void) | null): void {
  explorerToggle = toggle;
}

export function applyExplorerSetting(enabled: boolean): void {
  explorerToggle?.(enabled);
}

const accountListeners = new Set<() => void>();

export function onAccountsChanged(listener: () => void): () => void {
  accountListeners.add(listener);
  return () => accountListeners.delete(listener);
}

export function notifyAccountsChanged(): void {
  for (const listener of accountListeners) listener();
}

export function openGitLabSettings(): void {
  current?.openSettings(SETTINGS_ID);
}

export const SETTINGS_ID = "gitlab";
export const PANEL_ID = "gitlab";
export const DIFF_PANEL_ID = "gitlab-diff";
export const REPO_PANEL_ID = "gitlab-repo";
export const BOARD_PANEL_ID = "gitlab-board";
export const ITEM_PANEL_IDS = { issue: "gitlab-issue", mr: "gitlab-mr" } as const;

export const ITEM_PANEL_PARAMS = z.object({ item: z.string().min(1) });

export function openExplorerPanel(workspaceId: string): void {
  current?.workspaceLayout(workspaceId).open({ panelId: PANEL_ID }, { placement: { type: "explorer" } });
}

export function openItem(workspaceId: string, ref: ItemRef): void {
  current
    ?.workspaceLayout(workspaceId)
    .open({ panelId: ITEM_PANEL_IDS[ref.kind], params: { item: itemKey(ref) } });
}

export function closeTab(workspaceId: string, tabId: string): void {
  current?.workspaceLayout(workspaceId).close(tabId);
}

export function openBoard(workspaceId: string): void {
  current?.workspaceLayout(workspaceId).open({ panelId: BOARD_PANEL_ID });
}

export function openRepository(workspaceId: string): void {
  current?.workspaceLayout(workspaceId).open({ panelId: REPO_PANEL_ID });
}

export function openLocalFile(workspaceId: string, path: string, line: number | null): boolean {
  if (!current) {
    return false;
  }
  try {
    current
      .workspaceLayout(workspaceId)
      .open({ panelId: "paseo/file", params: line ? { path, lineStart: line } : { path } });
    return true;
  } catch {
    return false;
  }
}

export function openDiff(workspaceId: string, target: ItemRef): void {
  setDiffTarget(workspaceId, target);
  current?.workspaceLayout(workspaceId).open({ panelId: DIFF_PANEL_ID });
}

export function openAgent(workspaceId: string, agentId: string): void {
  current?.workspaceLayout(workspaceId).open({ panelId: "paseo/agent", params: { agentId } });
}
