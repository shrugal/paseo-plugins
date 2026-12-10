// Code that other plugins show and mark for the LSP plugin with `data-lsp-*` attributes, such as the
// GitLab plugin's merge request diffs: a root `data-lsp-code="1"`, line elements with a 1-based
// `data-lsp-line`, and host, workspace and path on the line or an element between it and the root.

export const MARKED_ROOT = '[data-lsp-code="1"]';

export interface MarkedClick {
  root: Element;
  serverId: string;
  workspaceId: string;
  path: string;
  line: number;
  text: string;
  character: number;
}

function attribute(element: Element, root: Element, name: string): string | undefined {
  for (let node: Element | null = element; node; node = node.parentElement) {
    const value = node.getAttribute(`data-lsp-${name}`);
    if (value !== null) return value;
    if (node === root) return undefined;
  }
  return undefined;
}

const isRelative = (path: string) => !/^([/\\]|[A-Za-z]:)/.test(path) && !path.split(/[/\\]/).includes("..");

type CaretDocument = Document & {
  caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null;
  caretRangeFromPoint?(x: number, y: number): Range | null;
};

/** The marked line and column a pointer event landed on, if it did. */
export function markedClickAt(event: PointerEvent): MarkedClick | undefined {
  const element = event.target instanceof Element ? event.target.closest("[data-lsp-line]") : null;
  const root = element?.closest(MARKED_ROOT);
  if (!element || !root) return undefined;
  const serverId = attribute(element, root, "host");
  const workspaceId = attribute(element, root, "workspace");
  const path = attribute(element, root, "path");
  const line = Number(attribute(element, root, "line"));
  if (!serverId || !workspaceId || !path || !isRelative(path) || !Number.isInteger(line) || line < 1)
    return undefined;
  const page = document as CaretDocument;
  const position = page.caretPositionFromPoint?.(event.clientX, event.clientY);
  const range = position ? undefined : page.caretRangeFromPoint?.(event.clientX, event.clientY);
  const node = position?.offsetNode ?? range?.startContainer;
  const offset = position?.offset ?? range?.startOffset ?? 0;
  if (!node || !element.contains(node)) return undefined;
  const before = document.createRange();
  before.setStart(element, 0);
  before.setEnd(node, offset);
  return {
    root,
    serverId,
    workspaceId,
    path,
    line,
    text: element.textContent ?? "",
    character: before.toString().length,
  };
}
