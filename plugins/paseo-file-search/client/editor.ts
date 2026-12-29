// Paseo has no plugin API for its editor's cursor, so this reads it the way the LSP plugin does: the
// pane's React context for the file and workspace, and CodeMirror's view from its DOM. Both are
// private; every lookup checks the shapes it needs and gives up when they change.

/** The parts of CodeMirror's `EditorView` used here. */
export interface EditorView {
  state: {
    doc: {
      lines: number;
      line(number: number): { from: number; to: number; text: string; number: number };
      lineAt(position: number): { from: number; to: number; text: string; number: number };
    };
    selection: { main: { from: number; to: number; head: number } };
    sliceDoc(from?: number, to?: number): string;
  };
  dispatch(spec: {
    selection: { anchor: number; head?: number };
    effects?: unknown;
    scrollIntoView?: boolean;
  }): void;
  focus(): void;
  readonly dom: HTMLElement;
  /** The parts of the document drawn on screen. */
  readonly visibleRanges: readonly { from: number; to: number }[];
  domAtPos(position: number): { node: Node; offset: number };
}

type ViewClass = { scrollIntoView?(position: number, options?: { y?: "center" }): unknown };

export interface PaneContext {
  serverId: string;
  workspaceId: string;
  target: { kind: string; path?: string };
}

type Fiber = { memoizedProps?: Record<string, unknown>; return?: Fiber | null };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isTarget = (value: unknown): value is PaneContext["target"] =>
  isObject(value) && typeof value.kind === "string";

export const EDITOR = '[data-testid="file-source-editor"]';

/**
 * The Paseo pane an element is drawn in, from the context values its React tree provides. Up to Paseo
 * 0.21 one value holds the IDs, the target and the commands. 0.22 moved the IDs into `workspace`, and
 * 0.23 the commands into `commands` and the target into a context of its own, right inside the pane's.
 */
export function paneOf(element: Element): PaneContext | undefined {
  const key = Object.keys(element).find((name) => name.startsWith("__reactFiber$"));
  let fiber = key ? (element as unknown as Record<string, Fiber>)[key] : undefined;
  let nearest: PaneContext["target"] | undefined;
  for (let depth = 0; fiber && depth < 150; depth += 1, fiber = fiber.return ?? undefined) {
    const value = fiber.memoizedProps?.value;
    if (!isObject(value)) continue;
    const ids = isObject(value.workspace) ? value.workspace : value;
    const commands = isObject(value.commands) ? value.commands : value;
    if (
      typeof ids.serverId === "string" &&
      typeof ids.workspaceId === "string" &&
      typeof commands.openFileInWorkspace === "function"
    ) {
      const target = isTarget(value.target) ? value.target : nearest;
      return target && { serverId: ids.serverId, workspaceId: ids.workspaceId, target };
    }
    // Other contexts may hold a `kind` too; the last one before the pane's context is its target.
    if (isTarget(value)) nearest = value;
  }
  return undefined;
}

function viewOf(editor: Element): EditorView | undefined {
  const content = editor.querySelector(".cm-content") as
    (Element & { cmTile?: { root?: { view?: EditorView } } }) | null;
  const view = content?.cmTile?.root?.view;
  return view && typeof view.dispatch === "function" && isObject(view.state) ? view : undefined;
}

export interface EditorHit {
  element: Element;
  view: EditorView;
  /** Relative to the workspace, as Paseo's file tab names it. */
  path: string;
}

function hitOf(element: Element, hostId: string, workspaceId: string): EditorHit | undefined {
  const pane = paneOf(element);
  const view = viewOf(element);
  if (!pane || !view || pane.serverId !== hostId || pane.workspaceId !== workspaceId) return undefined;
  if (pane.target.kind !== "file" || !pane.target.path) return undefined;
  return { element, view, path: pane.target.path };
}

/** The file editor that holds `node`, such as the focused element. */
export function editorAround(
  node: Element | null,
  hostId: string,
  workspaceId: string,
): EditorHit | undefined {
  const element = node?.closest(EDITOR);
  return element ? hitOf(element, hostId, workspaceId) : undefined;
}

/** A shown editor of `path` in the workspace. */
export function findEditor(hostId: string, workspaceId: string, path: string): EditorHit | undefined {
  for (const element of Array.from(document.querySelectorAll(EDITOR))) {
    if (element.getClientRects().length === 0) continue;
    const hit = hitOf(element, hostId, workspaceId);
    if (hit?.path === path) return hit;
  }
  return undefined;
}

/** The selection, when it is on one line, or the caret's line and column. */
export function editorCaret(view: EditorView): {
  line: number;
  character: number;
  text: string;
  selected: string;
} {
  const { main } = view.state.selection;
  const line = view.state.doc.lineAt(main.head);
  const start = view.state.doc.lineAt(main.from);
  if (main.from !== main.to && start.number === view.state.doc.lineAt(main.to).number) {
    return {
      line: start.number,
      character: main.from - start.from,
      text: start.text,
      selected: view.state.sliceDoc(main.from, main.to),
    };
  }
  return { line: line.number, character: main.head - line.from, text: line.text, selected: "" };
}

/** The main selection as `path:line:from:to`, or null when it spans lines. */
export function selectionKey(path: string, view: EditorView): string | null {
  const { main } = view.state.selection;
  const line = view.state.doc.lineAt(main.from);
  if (view.state.doc.lineAt(main.to).number !== line.number) return null;
  return targetKey(path, line.number, main.from - line.from, main.to - line.from);
}

export const targetKey = (path: string, line: number, from: number, to: number) =>
  `${path}:${line}:${from}:${to}`;

/** Selects `[from, to)` of a 1-based line where it is, without scrolling. */
export function selectInPlace(view: EditorView, line: number, from: number, to: number): void {
  const target = view.state.doc.line(line);
  view.dispatch({
    selection: {
      anchor: target.from + Math.min(from, target.text.length),
      head: target.from + Math.min(to, target.text.length),
    },
  });
}

/** Selects `[from, to)` of a 1-based line, centers it and focuses the editor. */
export function selectInEditor(view: EditorView, line: number, from: number, to: number): boolean {
  if (line > view.state.doc.lines) return false;
  const target = view.state.doc.line(line);
  const anchor = target.from + Math.min(from, target.text.length);
  const head = target.from + Math.min(to, target.text.length);
  const effect = (view.constructor as ViewClass).scrollIntoView?.(anchor, { y: "center" });
  view.dispatch(
    effect
      ? { selection: { anchor, head }, effects: effect }
      : { selection: { anchor, head }, scrollIntoView: true },
  );
  view.focus();
  return true;
}
