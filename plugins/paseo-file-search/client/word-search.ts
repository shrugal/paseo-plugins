import type { PluginWorkspaceCommandContext } from "@getpaseo/plugin/client";
import { createMatcher } from "../shared/matcher";
import { selectInEditor } from "./editor";
import { openTarget } from "./jump";
import { isWord, stepFrom, targetsInLines, type Location, type Target } from "./navigate";
import type { Sessions } from "./session";
import { sourceAt } from "./source";

const sameTarget = (a: Target, b: Target) =>
  a.path === b.path && a.line === b.line && a.from === b.from && a.to === b.to;

/**
 * Searches the word under the cursor of a file editor or diff. Once the workspace searched for it,
 * selects the next (`step` 1) or previous (-1) occurrence in the same file instead, starting over at
 * the other end of the file after the last one.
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
  if (!state.options) return;

  const results = session.targets();
  // The Search tab marks the occurrence when the results have it; unsaved edits can move it out.
  const markCurrent = (target: Target) => {
    const index = results.findIndex((result) => sameTarget(result, target));
    session.setCurrent(index === -1 ? null : index);
  };

  // In a file editor, the open document has the occurrences, unsaved edits included.
  if (source?.editor && source.location) {
    const { view, path } = source.editor;
    const targets = targetsInLines(path, view.state.sliceDoc().split("\n"), createMatcher(state.options));
    const index = stepFrom(targets, source.location, null, step);
    if (index === null) return;
    const target = targets[index]!;
    selectInEditor(view, target.line, target.from, target.to);
    markCurrent(target);
    return;
  }

  // In a diff, or without a cursor, the results of the clicked file or of the current occurrence.
  const current = state.current === null ? undefined : results[state.current];
  const path = source?.location?.path ?? current?.path;
  if (!path) return;
  const targets = results.filter((result) => result.path === path);
  const currentIndex = current ? targets.indexOf(current) : -1;
  const at: Location | null =
    source?.location ??
    (current && currentIndex !== -1 ? { path, line: current.line, character: current.from } : null);
  const index = at ? stepFrom(targets, at, currentIndex === -1 ? null : currentIndex, step) : null;
  if (index === null) return;
  const target = targets[index]!;
  markCurrent(target);
  void openTarget(workspaceLayout, workspace.hostId, workspace.id, target);
}
