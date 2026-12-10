import type { PluginWorkspaceCommandContext } from "@getpaseo/plugin/client";
import { openTarget } from "./jump";
import { isWord, stepFrom } from "./navigate";
import type { Sessions } from "./session";
import { sourceAt } from "./source";

/**
 * Searches the word under the cursor of a file editor or diff, or, when the workspace already
 * searched for it, opens the next (`step` 1) or previous (-1) occurrence and selects it there.
 */
export function wordSearch(context: PluginWorkspaceCommandContext, sessions: Sessions, step: 1 | -1): void {
  const { workspace, workspaceLayout } = context;
  const source =
    typeof document === "undefined"
      ? undefined
      : sourceAt(document.activeElement, workspace.hostId, workspace.id);
  const session = sessions.get(workspace.id);
  const state = session.getState();
  const searched = state.options && !state.options.regex ? state.options.query : undefined;

  if (source?.query && source.query !== searched) {
    session.search(
      {
        query: source.query,
        caseSensitive: true,
        wholeWord: isWord(source.query),
        regex: false,
        include: state.options?.include ?? "",
        exclude: state.options?.exclude ?? "",
      },
      "word",
      { anchor: source.location },
    );
    workspaceLayout.open({ panelId: "search" }, { placement: { type: "explorer" }, intent: "background" });
    workspaceLayout.explorer.show();
    return;
  }

  const targets = session.targets();
  if (targets.length === 0) return;
  const current = state.current;
  const index = source?.location
    ? stepFrom(targets, source.location, current, step)
    : current === null
      ? step === 1
        ? 0
        : targets.length - 1
      : (current + step + targets.length) % targets.length;
  if (index === null) return;
  session.setCurrent(index);
  void openTarget(workspaceLayout, workspace.hostId, workspace.id, targets[index]!);
}
