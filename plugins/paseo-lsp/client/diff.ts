import { nativePane } from './pane.ts';
import { nativeEditors, editorBuffers } from './native.ts';
import type { DiffModel, DiffSurface } from './diff-layout.ts';

// Finds Paseo's diff viewers on the page and reads their layout; diff-layout.ts maps that layout to lines and boxes.
const ROOT = '[data-testid="git-diff-canvas-root"]';
type Fiber = { memoizedProps?: Record<string, unknown>; memoizedState?: unknown; return?: Fiber | null };
type Hook = { memoizedState?: unknown; next?: Hook | null };
function object(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null; }
function isModel(value: unknown): value is DiffModel {
  return object(value) && Array.isArray(value.files) && Array.isArray(value.rows) && typeof value.lineHeight === 'number' && typeof value.viewportWidth === 'number';
}

// shortcut: React's fiber, the diff component's props and the order of its refs are private; fail closed if they change.
export function diffSurface(root: Element): DiffSurface | undefined {
  const pane = nativePane(root as HTMLElement);
  const scroll = root.querySelector<HTMLElement>('[data-testid="git-diff-scroll"]'), content = scroll?.firstElementChild;
  if (!pane || !(root instanceof HTMLElement) || !scroll || !(content instanceof HTMLElement)) return;
  const key = Object.keys(root).find(key => key.startsWith('__reactFiber$'));
  let fiber = key ? (root as unknown as Record<string, Fiber>)[key] : undefined;
  for (let depth = 0; fiber && depth < 40; depth++, fiber = fiber.return ?? undefined) {
    const props = fiber.memoizedProps;
    if (props && Array.isArray(props.files) && object(props.displayPreferences) && object(props.mode)) break;
  }
  const mode = fiber?.memoizedProps?.mode, toggle = fiber?.memoizedProps?.onToggleFile;
  let model: DiffModel | undefined, offsets: Map<string, number> | undefined;
  for (let hook = fiber?.memoizedState as Hook | undefined, count = 0; object(hook) && count < 200; hook = hook.next ?? undefined, count++) {
    const ref = hook.memoizedState;
    if (!object(ref) || Object.keys(ref).length !== 1 || !('current' in ref)) continue;
    if (!model && isModel(ref.current)) model = ref.current;
    else if (!offsets && ref.current instanceof Map) offsets = ref.current as Map<string, number>;
  }
  // A commit's diff shows an old state of its files, a working diff the current one.
  return model && offsets ? { root, scroll, content, pane, model, offsets, working: object(mode) && mode.kind === 'working', toggle: typeof toggle === 'function' ? toggle as DiffSurface['toggle'] : undefined } : undefined;
}
export function diffSurfaces(hostId: string, workspaceId?: string) {
  const surfaces: DiffSurface[] = [];
  for (const root of document.querySelectorAll(ROOT)) {
    const surface = diffSurface(root);
    if (surface && surface.pane.serverId === hostId && (!workspaceId || surface.pane.workspaceId === workspaceId)) surfaces.push(surface);
  }
  return surfaces;
}
export function surfaceAt(hostId: string, target: EventTarget | null) {
  const root = target instanceof Element ? target.closest(ROOT) : null;
  const surface = root ? diffSurface(root) : undefined;
  return surface?.pane.serverId === hostId ? surface : undefined;
}
export function inDiff(target: EventTarget | null) { return target instanceof Element && !!target.closest(ROOT); }
// A layer over the canvas and under the sticky file headers, which scrolls with the diff.
export function diffLayer(surface: DiffSurface, id: string) {
  let layer = [...surface.content.children].find(child => child instanceof HTMLElement && child.dataset.lspDiff === id) as HTMLElement | undefined;
  if (!layer) {
    layer = document.createElement('div'); layer.dataset.lspDiff = id;
    layer.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;z-index:1;pointer-events:none;overflow:hidden';
    surface.content.append(layer);
  }
  return layer;
}
// Mounted editor buffers of a workspace, which a lookup from the diff sends like one from an editor.
export function workspaceBuffers(hostId: string, workspaceId: string) {
  const bindings = nativeEditors(hostId, workspaceId);
  return bindings.length ? editorBuffers(bindings[0], bindings) : [];
}
