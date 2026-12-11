import { DIFF_ROOT, diffClickAt } from "./diff";
import { editorAround, type EditorHit } from "./editor";
import { MARKED_ROOT, markedClickAt } from "./marked";
import { wordAt, type Target } from "./navigate";

/** The longest selection that becomes a query. */
const MAX_QUERY = 200;

/** A word clicked in a diff, at its place in the file. */
export type ClickedWord = Target & { query: string };

/** What a word search starts from: the focused file editor, or else the word clicked last in a diff. */
export type WordSource = { editor: EditorHit } | { clicked: ClickedWord };

interface Click {
  root: Element;
  serverId: string;
  workspaceId: string;
  path: string;
  line: number | null;
  text: string;
  character: number;
}

/** A diff has no caret, so the last click on its code stands in for one. */
let lastClick: Click | undefined;

/** Records where a primary click on a diff's or marked code landed. */
export function rememberClick(event: PointerEvent): void {
  if (event.button !== 0) return;
  const target = event.target instanceof Element ? event.target : null;
  if (!target?.closest(`${DIFF_ROOT}, ${MARKED_ROOT}`)) return;
  lastClick = diffClickAt(event) ?? markedClickAt(event);
}

export function forgetClicks(): void {
  lastClick = undefined;
}

/** A selection on one line is the query as it is; otherwise the word at the caret. */
export function queryAt(text: string, character: number, selected = ""): string | undefined {
  if (selected) return selected.trim() && selected.length <= MAX_QUERY ? selected : undefined;
  const word = wordAt(text, character);
  return word && text.slice(word.from, word.to);
}

const isTyping = (element: Element | null) =>
  !!element?.closest("input, textarea, [contenteditable='true']") && !element.closest(".cm-editor");

/**
 * The focused file editor, or the word clicked last in a diff while nothing else has the keyboard.
 * Undefined anywhere else, and for a click on a removed line, which the file does not have.
 */
export function sourceAt(
  active: Element | null,
  hostId: string,
  workspaceId: string,
): WordSource | undefined {
  const editor = editorAround(active, hostId, workspaceId);
  if (editor) return { editor };
  const click = lastClick;
  if (!click?.root.isConnected || click.serverId !== hostId || click.workspaceId !== workspaceId)
    return undefined;
  if (active && active !== document.body && !click.root.contains(active)) {
    if (isTyping(active) || active.closest(".cm-editor")) return undefined;
  }
  const word = wordAt(click.text, click.character);
  if (click.line === null || !word) return undefined;
  const query = click.text.slice(word.from, word.to);
  return { clicked: { path: click.path, line: click.line, from: word.from, to: word.to, query } };
}
