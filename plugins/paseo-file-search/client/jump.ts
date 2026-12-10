import type { PluginWorkspaceLayout } from "@getpaseo/plugin/client";
import { findEditor, selectInEditor, type EditorView } from "./editor";
import type { Target } from "./navigate";

const WAIT_MS = 4000;
/** Paseo may still restore a file's view after it loads; a selection it moved is set again once. */
const SETTLE_MS = 300;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** The next frame, so a file that just loaded is selected before it shows its first lines for long. */
const nextFrame = () =>
  typeof requestAnimationFrame === "function"
    ? new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    : sleep(16);

/** Counts jumps, so a jump still waiting for its editor gives way to a newer one. */
let latest = 0;

function selectTarget(hostId: string, workspaceId: string, target: Target): EditorView | undefined {
  const hit = findEditor(hostId, workspaceId, target.path);
  if (!hit || hit.view.state.doc.lines < target.line) return undefined;
  return selectInEditor(hit.view, target.line, target.from, target.to) ? hit.view : undefined;
}

function isSelected(hostId: string, workspaceId: string, target: Target): boolean {
  const hit = findEditor(hostId, workspaceId, target.path);
  if (!hit || hit.view.state.doc.lines < target.line) return false;
  const line = hit.view.state.doc.line(target.line);
  const { main } = hit.view.state.selection;
  return (
    main.from === line.from + target.from && main.to === line.from + Math.min(target.to, line.text.length)
  );
}

/**
 * Shows an occurrence in Paseo's file tab and selects it. The tab is opened or focused without a line,
 * because Paseo moves the cursor to the start of a tab's line itself, a moment after the selection
 * here. Only when the editor cannot be read does the tab get the line, so it still shows the match.
 */
export async function openTarget(
  layout: PluginWorkspaceLayout,
  hostId: string,
  workspaceId: string,
  target: Target,
): Promise<EditorView | undefined> {
  const jump = ++latest;
  // The file on screen already, as for the next match in the same file: select in place.
  const shown = selectTarget(hostId, workspaceId, target);
  if (shown) return shown;
  try {
    const tab = layout
      .get()
      .tabs.find((item) => item.panelId === "paseo/file" && item.params.path === target.path);
    if (tab) layout.focus(tab.id);
    else layout.open({ panelId: "paseo/file", params: { path: target.path } });
  } catch (error) {
    console.warn("[file-search] Could not open the file", error);
    return undefined;
  }
  for (const started = Date.now(); Date.now() - started < WAIT_MS;) {
    if (jump !== latest) return undefined;
    const view = selectTarget(hostId, workspaceId, target);
    if (view) {
      await sleep(SETTLE_MS);
      if (jump === latest && !isSelected(hostId, workspaceId, target))
        selectTarget(hostId, workspaceId, target);
      return view;
    }
    await nextFrame();
  }
  if (jump !== latest) return undefined;
  try {
    layout.open({ panelId: "paseo/file", params: { path: target.path, lineStart: target.line } });
  } catch (error) {
    console.warn("[file-search] Could not open the file", error);
  }
  return undefined;
}
