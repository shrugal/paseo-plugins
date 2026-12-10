import { paneOf } from "./editor";

// Paseo 0.20 paints its diff on a canvas, so its text is not in the DOM and it has no caret. Its layout
// lives in refs of the component that draws it; this reads them the way the LSP plugin does, to find the
// line and character a click landed on. The refs and the component's props are private, so each read
// checks their shapes and gives up when they change.

export const DIFF_ROOT = '[data-testid="git-diff-canvas-root"]';

interface Grapheme {
  start: number;
  end: number;
  width: number;
}

export interface DiffCell {
  type: string;
  content: string;
  reviewTarget: { newLineNumber?: number | null; oldLineNumber?: number | null } | null;
  fragments: { start: number; end: number; top: number; graphemes: Grapheme[] }[];
}

export interface DiffModel {
  files: {
    path: string;
    top: number;
    bottom: number;
    bodyTop: number;
    rowStart: number;
    rowEnd: number;
    gutterWidth: number;
    isCollapsed?: boolean;
  }[];
  rows: { kind: string; top: number; height: number; reviewHeight: number; cells: (DiffCell | null)[] }[];
  lineHeight: number;
  viewportWidth: number;
}

/** Pixels Paseo leaves between the line numbers and the code. */
const CODE_INSET = 8;

/** A click on a diff's code: its file, the line on the new side (none on a removed line), the text and the column. */
export interface DiffSpot {
  path: string;
  line: number | null;
  text: string;
  character: number;
}

/** Maps a point, in the coordinates of the diff's scrolled content, to a character of a line. */
export function spotInModel(
  model: DiffModel,
  offsets: ReadonlyMap<string, number>,
  left: number,
  top: number,
): DiffSpot | undefined {
  const file = model.files.find((item) => item.top <= top && top < item.bottom);
  if (!file || file.isCollapsed || top < file.bodyTop) return undefined;
  const row = model.rows
    .slice(file.rowStart, file.rowEnd)
    .find((item) => item.top <= top && top < item.top + item.height);
  if (
    !row ||
    row.kind !== "line" ||
    row.cells.length === 0 ||
    top >= row.top + row.height - row.reviewHeight
  ) {
    return undefined;
  }
  const width = model.viewportWidth / row.cells.length;
  const index = Math.min(row.cells.length - 1, Math.max(0, Math.floor(left / width)));
  const cell = row.cells[index];
  if (!cell || cell.type === "header") return undefined;
  const fragment =
    cell.fragments[
      Math.min(cell.fragments.length - 1, Math.max(0, Math.floor((top - row.top) / model.lineHeight)))
    ];
  let offset = left - index * width - file.gutterWidth - CODE_INSET + (offsets.get(file.path) ?? 0);
  if (!fragment || offset < 0) return undefined;
  const newLine = cell.reviewTarget?.newLineNumber;
  const line = typeof newLine === "number" && newLine > 0 ? newLine : null;
  for (const grapheme of fragment.graphemes) {
    if (offset < grapheme.width)
      return { path: file.path, line, text: cell.content, character: grapheme.start };
    offset -= grapheme.width;
  }
  return { path: file.path, line, text: cell.content, character: fragment.end };
}

type Fiber = { memoizedProps?: Record<string, unknown>; memoizedState?: unknown; return?: Fiber | null };
type Hook = { memoizedState?: unknown; next?: Hook | null };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isModel = (value: unknown): value is DiffModel =>
  isObject(value) &&
  Array.isArray(value.files) &&
  Array.isArray(value.rows) &&
  typeof value.lineHeight === "number" &&
  typeof value.viewportWidth === "number";

/** The layout model and per-file horizontal scroll of a diff, read from its component's refs. */
function readDiff(root: Element): { model: DiffModel; offsets: Map<string, number> } | undefined {
  const key = Object.keys(root).find((name) => name.startsWith("__reactFiber$"));
  let fiber = key ? (root as unknown as Record<string, Fiber>)[key] : undefined;
  for (let depth = 0; fiber && depth < 40; depth += 1, fiber = fiber.return ?? undefined) {
    const props = fiber.memoizedProps;
    if (props && Array.isArray(props.files) && isObject(props.displayPreferences) && isObject(props.mode))
      break;
  }
  let model: DiffModel | undefined;
  let offsets: Map<string, number> | undefined;
  let hook = fiber?.memoizedState as Hook | undefined;
  for (let count = 0; isObject(hook) && count < 200; count += 1, hook = hook.next ?? undefined) {
    const ref = hook.memoizedState;
    if (!isObject(ref) || Object.keys(ref).length !== 1 || !("current" in ref)) continue;
    if (!model && isModel(ref.current)) model = ref.current;
    else if (!offsets && ref.current instanceof Map) offsets = ref.current as Map<string, number>;
  }
  return model && offsets ? { model, offsets } : undefined;
}

export interface DiffClick extends DiffSpot {
  root: Element;
  serverId: string;
  workspaceId: string;
}

/** Where a pointer event landed in a diff's code, if it did. */
export function diffClickAt(event: PointerEvent): DiffClick | undefined {
  const root = event.target instanceof Element ? event.target.closest(DIFF_ROOT) : null;
  const scroll = root?.querySelector('[data-testid="git-diff-scroll"]');
  const pane = root ? paneOf(root) : undefined;
  const layout = root ? readDiff(root) : undefined;
  if (!root || !scroll || !pane || !layout) return undefined;
  const box = root.getBoundingClientRect();
  const spot = spotInModel(
    layout.model,
    layout.offsets,
    event.clientX - box.left,
    event.clientY - box.top + scroll.scrollTop,
  );
  return spot && { ...spot, root, serverId: pane.serverId, workspaceId: pane.workspaceId };
}
