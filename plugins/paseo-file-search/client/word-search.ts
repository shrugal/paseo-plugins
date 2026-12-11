import type { PluginWorkspaceCommandContext } from "@getpaseo/plugin/client";
import type { SearchOptions } from "../shared/contract";
import { createMatcher } from "../shared/matcher";
import {
  editorCaret,
  selectInEditor,
  selectInPlace,
  selectionKey,
  targetKey,
  type EditorHit,
  type EditorView,
} from "./editor";
import { openTarget } from "./jump";
import { isWord, stepFrom, targetAt, targetsInLines, wordToSelect, type Target } from "./navigate";
import { queryAt, sourceAt, type ClickedWord } from "./source";
import type { WordHighlights } from "./word-highlights";

/** The part of the occurrence marks a press uses. */
export type Marks = Pick<WordHighlights, "show" | "isShownIn">;

/**
 * What the last press left: the word it searches and the selection it made. A press whose editor
 * still has that selection is a repeat and steps to the next occurrence; any other press starts over.
 */
let armed: { options: SearchOptions; key: string } | null = null;

/** Forgets the last press, for the plugin's shutdown. */
export function disarmWordSearch(): void {
  armed = null;
}

/** Finds the query in the file as it is written, and a word only as a whole word. */
const optionsFor = (query: string): SearchOptions => ({
  query,
  caseSensitive: true,
  wholeWord: isWord(query),
  regex: false,
  include: "",
  exclude: "",
});

/** The occurrences in the editor's document, unsaved edits included. */
const occurrencesIn = (view: EditorView, path: string, options: SearchOptions) =>
  targetsInLines(path, view.state.sliceDoc().split("\n"), createMatcher(options));

function arm(path: string, target: Target, options: SearchOptions): void {
  armed = { options, key: targetKey(path, target.line, target.from, target.to) };
}

/**
 * Ctrl+D and Ctrl+Shift+D. They work in the current file only: nothing searches the workspace or
 * changes the Search tab. The first press in a file editor selects the whole word under the cursor (or
 * keeps a selection on one line) and marks its occurrences in the file. Each further press selects the
 * next (`step` 1) or previous (-1) occurrence, starting over at the other end after the last one. In a
 * diff, a press opens the file with the clicked word selected, and further presses go on there.
 */
export function wordSearch(context: PluginWorkspaceCommandContext, highlights: Marks, step: 1 | -1): void {
  const { workspace, workspaceLayout } = context;
  if (typeof document === "undefined") return;
  const source = sourceAt(document.activeElement, workspace.hostId, workspace.id);
  if (!source) return;
  if ("editor" in source) {
    pressInEditor(source.editor, highlights, step);
    return;
  }
  const clicked = source.clicked;
  void openTarget(workspaceLayout, workspace.hostId, workspace.id, clicked).then((view) => {
    if (view) selectClicked(view, clicked, highlights);
  });
}

/** One press in a file editor. */
export function pressInEditor({ view, path }: EditorHit, highlights: Marks, step: 1 | -1): void {
  const caret = editorCaret(view);
  if (armed && armed.key === selectionKey(path, view) && caret.selected === armed.options.query) {
    const options = armed.options;
    const at = { path, line: caret.line, character: caret.character };
    const targets = occurrencesIn(view, path, options);
    const index = stepFrom(targets, at, null, step);
    if (index === null) return;
    const target = targets[index]!;
    selectInEditor(view, target.line, target.from, target.to);
    arm(path, target, options);
    if (!highlights.isShownIn(view)) highlights.show(view, options);
    return;
  }
  const word = wordToSelect(caret.text, caret.character, caret.selected);
  const query = word
    ? caret.text.slice(word.from, word.to)
    : queryAt(caret.text, caret.character, caret.selected);
  if (!query) return;
  const from = word ? word.from : caret.character;
  const to = word ? word.to : caret.character + caret.selected.length;
  if (word) selectInPlace(view, caret.line, from, to);
  const options = optionsFor(query);
  arm(path, { path, line: caret.line, from, to }, options);
  highlights.show(view, options);
}

/**
 * Selects the word clicked in a diff in the file the diff opened. The diff can show another version
 * of the file than the editor has; then the occurrence after the clicked spot stands in for it.
 */
export function selectClicked(view: EditorView, clicked: ClickedWord, highlights: Marks): void {
  const options = optionsFor(clicked.query);
  const targets = occurrencesIn(view, clicked.path, options);
  const at = { path: clicked.path, line: clicked.line, character: clicked.from };
  const index = targetAt(targets, at) ?? stepFrom(targets, at, null, 1);
  if (index === null) return;
  const target = targets[index]!;
  selectInEditor(view, target.line, target.from, target.to);
  arm(clicked.path, target, options);
  highlights.show(view, options);
}
