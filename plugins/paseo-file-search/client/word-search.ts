import type { PluginWorkspaceCommandContext } from "@getpaseo/plugin/client";
import type { SearchOptions } from "../shared/contract";
import { createMatcher } from "../shared/matcher";
import {
  editorCaret,
  selectInEditor,
  selectInPlace,
  selectionKey,
  targetKey,
  type EditorView,
} from "./editor";
import { openTarget } from "./jump";
import { isWord, stepFrom, targetsInLines, wordToSelect, type Location, type Target } from "./navigate";
import type { Sessions } from "./session";
import { sourceAt } from "./source";
import type { WordHighlights } from "./word-highlights";

/**
 * What the last press left: the word and the selection it made, or the diff click it used. A press
 * that finds the same is a repeat and steps to the next occurrence; any other press starts over.
 */
let armed: { query: string; key: string } | null = null;

const sameTarget = (a: Target, b: Target) =>
  a.path === b.path && a.line === b.line && a.from === b.from && a.to === b.to;

/** Forgets the last press, for the plugin's shutdown. */
export function disarmWordSearch(): void {
  armed = null;
}

/**
 * The first press in a file editor selects the whole word under the cursor (or keeps a selection on
 * one line), marks its occurrences in the file and searches the workspace for it. Each further press
 * selects the next (`step` 1) or previous (-1) occurrence in the same file, starting over at the other
 * end after the last one. In a diff, the first press searches the clicked word and further presses
 * open the file at the next occurrence after it.
 */
export function wordSearch(
  context: PluginWorkspaceCommandContext,
  sessions: Sessions,
  highlights: WordHighlights,
  step: 1 | -1,
): void {
  const { workspace, workspaceLayout } = context;
  const source =
    typeof document === "undefined"
      ? undefined
      : sourceAt(document.activeElement, workspace.hostId, workspace.id);
  const session = sessions.get(workspace.id);
  const state = session.getState();
  const searched = state.options && !state.options.regex ? state.options.query : undefined;

  const search = (query: string, location: Location | null): SearchOptions => {
    if (query === searched && state.options) return state.options;
    const options = {
      query,
      caseSensitive: true,
      wholeWord: isWord(query),
      regex: false,
      include: state.options?.include ?? "",
      exclude: state.options?.exclude ?? "",
    };
    session.search(options, "word", { anchor: location });
    workspaceLayout.open({ panelId: "search" }, { placement: { type: "explorer" }, intent: "background" });
    workspaceLayout.explorer.show();
    return options;
  };
  const results = session.targets();
  // The Search tab marks the occurrence when the results have it; unsaved edits can move it out.
  const markCurrent = (target: Target) => {
    const index = results.findIndex((result) => sameTarget(result, target));
    session.setCurrent(index === -1 ? null : index);
  };
  const landed = (target: Target, view: EditorView | undefined, options: SearchOptions) => {
    armed = { query: options.query, key: targetKey(target.path, target.line, target.from, target.to) };
    markCurrent(target);
    if (view && !highlights.isShownIn(view)) highlights.show(view, options);
  };

  const editor = source?.editor;
  if (editor && source.location) {
    const { view, path } = editor;
    const key = selectionKey(path, view);
    const repeat = !!armed && armed.query === searched && armed.key === key;
    if (!repeat) {
      const caret = editorCaret(view);
      const word = wordToSelect(caret.text, caret.character, caret.selected);
      const query = word ? caret.text.slice(word.from, word.to) : caret.selected ? source.query : undefined;
      if (query) {
        const from = word ? word.from : caret.character;
        const to = word ? word.to : caret.character + caret.selected.length;
        if (word) selectInPlace(view, caret.line, from, to);
        const options = search(query, { path, line: caret.line, character: from });
        const target = { path, line: caret.line, from, to };
        armed = { query, key: targetKey(path, caret.line, from, to) };
        if (query === searched) markCurrent(target);
        highlights.show(view, options);
        return;
      }
      if (!state.options) return;
    }
    // Step through the occurrences in the editor's document, unsaved edits included.
    const options = state.options!;
    const targets = targetsInLines(path, view.state.sliceDoc().split("\n"), createMatcher(options));
    const index = stepFrom(targets, source.location, null, step);
    if (index === null) return;
    const target = targets[index]!;
    selectInEditor(view, target.line, target.from, target.to);
    landed(target, view, options);
    return;
  }

  // A diff: the first press after a click searches its word, further ones step through the file.
  if (source?.clickId !== undefined) {
    const key = `click:${source.clickId}`;
    const repeat = !!armed && armed.query === searched && armed.key === key;
    if (!repeat) {
      const query = source.query ?? searched;
      if (!query) return;
      search(query, source.location);
      armed = { query, key };
      return;
    }
  }
  if (!state.options) return;
  const options = state.options;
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
  void openTarget(workspaceLayout, workspace.hostId, workspace.id, target).then((view) =>
    landed(target, view, options),
  );
}
