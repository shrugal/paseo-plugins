import type { PluginClientContext } from "@getpaseo/plugin/client";
import { z } from "zod";
import type { ItemRef } from "../shared/contract";
import { setDiffTarget } from "./diff-target";
import { openItemTab, tabKey } from "./item-tabs";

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
export const ITEM_PANEL_ID = "gitlab-item";

export const ITEM_PANEL_PARAMS = z.object({ item: z.string().min(1) });

interface ParamsLayout {
  open(target: { panelId: string; params: Record<string, string | number> }): unknown;
}

function openWithParams(
  workspaceId: string,
  panelId: string,
  params: Record<string, string | number>,
): boolean {
  const layout = (
    current as unknown as { workspaceLayout?: (id: string) => ParamsLayout } | null
  )?.workspaceLayout?.(workspaceId);
  if (!layout) {
    return false;
  }
  try {
    layout.open({ panelId, params });
    return true;
  } catch {
    return false;
  }
}

export function openItem(workspaceId: string, ref: ItemRef, title: string | null = null): void {
  openItemTab(workspaceId, ref, title);
  if (!openWithParams(workspaceId, ITEM_PANEL_ID, { item: tabKey(ref) })) {
    current?.openPanel(ITEM_PANEL_ID, { workspaceId, location: "workspace" });
  }
}

export function openBoard(workspaceId: string): void {
  current?.openPanel(BOARD_PANEL_ID, { workspaceId, location: "workspace" });
}

export function openRepository(workspaceId: string): void {
  current?.openPanel(REPO_PANEL_ID, { workspaceId, location: "workspace" });
}

export function openLocalFile(workspaceId: string, path: string, line: number | null): boolean {
  return openWithParams(workspaceId, "paseo/file", line ? { path, lineStart: line } : { path });
}

export function openDiff(workspaceId: string, target: ItemRef): void {
  setDiffTarget(workspaceId, target);
  current?.openPanel(DIFF_PANEL_ID, { workspaceId, location: "workspace" });
}
