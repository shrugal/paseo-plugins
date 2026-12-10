import type { PluginWorkspaceLayout } from "@getpaseo/plugin/client";
import { findEditor, selectInEditor } from "./editor";
import type { Target } from "./navigate";

const WAIT_MS = 4000;
const POLL_MS = 50;
/** Paseo moves to a tab's line once the file has loaded, which can land after the selection here. */
const SETTLE_MS = 300;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Opens an occurrence in Paseo's file tab and selects it once the editor shows the file. */
export async function openTarget(
  layout: PluginWorkspaceLayout,
  hostId: string,
  workspaceId: string,
  target: Target,
): Promise<void> {
  try {
    layout.open({ panelId: "paseo/file", params: { path: target.path, lineStart: target.line } });
  } catch (error) {
    console.warn("[file-search] Could not open the file", error);
    return;
  }
  const isSelected = () => {
    const hit = findEditor(hostId, workspaceId, target.path);
    if (!hit || hit.view.state.doc.lines < target.line) return false;
    const line = hit.view.state.doc.line(target.line);
    const { main } = hit.view.state.selection;
    return (
      main.from === line.from + target.from && main.to === line.from + Math.min(target.to, line.text.length)
    );
  };
  for (let waited = 0; waited < WAIT_MS; waited += POLL_MS) {
    const hit = findEditor(hostId, workspaceId, target.path);
    if (
      hit &&
      hit.view.state.doc.lines >= target.line &&
      selectInEditor(hit.view, target.line, target.from, target.to)
    ) {
      await sleep(SETTLE_MS);
      const again = findEditor(hostId, workspaceId, target.path);
      if (again && !isSelected()) selectInEditor(again.view, target.line, target.from, target.to);
      return;
    }
    await sleep(POLL_MS);
  }
}
