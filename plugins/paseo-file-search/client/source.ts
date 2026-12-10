import { DIFF_ROOT, diffClickAt } from "./diff";
import { editorAround, editorCaret, type EditorHit } from "./editor";
import { MARKED_ROOT, markedClickAt } from "./marked";
import { wordAt, type Location } from "./navigate";

/** The longest selection that becomes a query. */
const MAX_QUERY = 200;

/** What a word search starts from: the word, and where the cursor is when it is in a file. */
export interface WordSource {
  query: string | undefined;
  location: Location | null;
  /** The file editor the cursor is in, when it is in one. */
  editor?: EditorHit;
  /** Counts clicks on diffs, so a key pressed again after the same click can tell. */
  clickId?: number;
}

interface Click {
  id: number;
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
let clicks = 0;

/** Records where a primary click on a diff's or marked code landed. */
export function rememberClick(event: PointerEvent): void {
  if (event.button !== 0) return;
  const target = event.target instanceof Element ? event.target : null;
  if (!target?.closest(`${DIFF_ROOT}, ${MARKED_ROOT}`)) return;
  const click = diffClickAt(event) ?? markedClickAt(event);
  lastClick = click && { ...click, id: ++clicks };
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
 * The word under the cursor of the focused file editor, or of the diff clicked last while nothing
 * else has the keyboard. Undefined anywhere else.
 */
export function sourceAt(
  active: Element | null,
  hostId: string,
  workspaceId: string,
): WordSource | undefined {
  const editor = editorAround(active, hostId, workspaceId);
  if (editor) {
    const caret = editorCaret(editor.view);
    return {
      query: queryAt(caret.text, caret.character, caret.selected),
      location: { path: editor.path, line: caret.line, character: caret.character },
      editor,
    };
  }
  const click = lastClick;
  if (!click?.root.isConnected || click.serverId !== hostId || click.workspaceId !== workspaceId)
    return undefined;
  if (active && active !== document.body && !click.root.contains(active)) {
    if (isTyping(active) || active.closest(".cm-editor")) return undefined;
  }
  return {
    query: queryAt(click.text, click.character),
    location: click.line === null ? null : { path: click.path, line: click.line, character: click.character },
    clickId: click.id,
  };
}
