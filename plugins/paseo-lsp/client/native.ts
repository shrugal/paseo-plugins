import type { EditorView } from '@codemirror/view';
import type { IntelligenceColors } from './intelligence.ts';
import { renameChanges, renameInput, renameReview } from './rename.ts';
import { symbolPicker, type PickerOptions } from './symbol-picker.ts';
import { kindFilter } from './kind-filter.ts';
import { nameRange, type SymbolTarget } from './symbol-match.ts';
import { setRenamePreview } from './rename-preview.ts';
import type { EditorApi, Target } from '../shared/contracts.ts';
import { setResults, clearResults, getHistory, setHistory, appendHistory } from './results.ts';
import { surfaceAt, workspaceBuffers } from './diff.ts';
import { diffPoint, wordAt, type DiffPoint } from './diff-layout.ts';
import { markedAt, markedPoint, markedScope, type MarkedPoint } from './marked.ts';

export type Pane = {
  serverId: string; workspaceId: string; target: { kind: string; path?: string };
  openFileInWorkspace(input: { location: { path: string; lineStart: number; lineEnd: number }; disposition: 'main' }): void;
};
type Fiber = { memoizedProps?: Record<string, unknown>; return?: Fiber | null };
export type Binding = { element: HTMLElement; view: EditorView; pane: Pane; path: string };
function object(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null; }

// shortcut: React's DOM fiber key and Paseo's pane context are private; fail closed if their shapes change.
export function nativePane(element: HTMLElement): Pane | undefined {
  const key = Object.keys(element).find(key => key.startsWith('__reactFiber$'));
  let fiber = key ? (element as unknown as Record<string, Fiber>)[key] : undefined;
  for (let depth = 0; fiber && depth < 150; depth++, fiber = fiber.return ?? undefined) {
    const value = fiber.memoizedProps?.value;
    if (object(value) && typeof value.serverId === 'string' && typeof value.workspaceId === 'string' && object(value.target) && typeof value.openFileInWorkspace === 'function') return value as unknown as Pane;
  }
}
export function nativeEditors(hostId: string, workspaceId?: string): Binding[] {
  const bindings: Binding[] = [];
  for (const element of document.querySelectorAll<HTMLElement>('[data-testid="file-source-editor"]')) {
    const pane = nativePane(element);
    if (!pane || pane.serverId !== hostId || (workspaceId && pane.workspaceId !== workspaceId) || pane.target.kind !== 'file' || !pane.target.path) continue;
    // shortcut: CodeMirror stores its view on a private DOM tile; update if that layout changes.
    const content = element.querySelector('.cm-content') as (HTMLElement & { cmTile?: { root?: { view?: EditorView } } }) | null;
    const view = content?.cmTile?.root?.view;
    if (view && !view.state.readOnly) bindings.push({ element, pane, view, path: pane.target.path });
  }
  return bindings;
}
export function editorBuffers(source: Binding, bindings = nativeEditors(source.pane.serverId, source.pane.workspaceId)) {
  const buffers = new Map<string, string>();
  for (const binding of bindings) {
    const text = binding.view.state.sliceDoc();
    if (binding.path !== source.path && buffers.has(binding.path) && buffers.get(binding.path) !== text) throw new Error('Another file has differing buffers in multiple native panes. Save or reconcile those panes first.');
    buffers.set(binding.path, text);
  }
  buffers.set(source.path, source.view.state.sliceDoc());
  return [...buffers].map(([path, text]) => ({ path, text }));
}
const mac = /Mac|iPhone|iPad/.test(navigator.platform);
export class NativeNavigation {
  private editorId = `native-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  private sessions = new Set<string>();
  private stopped = false;
  private request = 0;
  private busy = false;
  private pending = new Set<() => void>();
  private sidePress?: number;
  // The diff has no caret, so F12 there looks up the last character clicked in it.
  private diffClicks = new WeakMap<HTMLElement, DiffPoint>();
  // Marked code has no caret either: F12 looks up the last character clicked in a root, or with nothing focused the
  // last one clicked anywhere.
  private markedClicks = new WeakMap<HTMLElement, MarkedPoint>();
  private lastMarked?: MarkedPoint;
  // A Cmd/Ctrl-click this adapter follows in marked code, whose mouse and click events the page must not see.
  private claimed = false;
  constructor(private api: EditorApi, readonly hostId: string, private openResults: (workspaceId: string) => void, public notify: (message: string, error?: boolean) => void, private openDiff: (workspaceId: string) => void = () => {}, private openFile?: (workspaceId: string, path: string, line: number) => void) {
    document.addEventListener('keydown', this.key, true);
    document.addEventListener('pointerdown', this.diffPointer, true);
    document.addEventListener('mousedown', this.mouse, true);
    document.addEventListener('mouseup', this.mouseUp, true);
    document.addEventListener('click', this.click, true);
  }
  colors?: IntelligenceColors;
  update(api: EditorApi, notify: (message: string, error?: boolean) => void) { this.api = api; this.notify = notify; }
  private binding(event: Event) {
    const element = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-testid="file-source-editor"]') : null;
    return element ? nativeEditors(this.hostId).find(binding => binding.element === element) : undefined;
  }
  private travelBy(workspaceId: string, step: number) {
    const history = getHistory(this.hostId, workspaceId);
    const index = (history?.index ?? -1) + step;
    if (!history || index < 0 || index >= history.targets.length) return false;
    history.open(index); return true;
  }
  private key = (event: KeyboardEvent) => {
    const step = event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && ['ArrowLeft', 'ArrowRight'].includes(event.key) ? (event.key === 'ArrowLeft' ? -1 : 1)
      : mac && event.ctrlKey && !event.altKey && !event.metaKey && ['-', '_'].includes(event.key) ? (event.shiftKey ? 1 : -1) : 0;
    if (step) {
      const workspaceId = this.binding(event)?.pane.workspaceId ?? surfaceAt(this.hostId, event.target)?.pane.workspaceId ?? markedScope(this.hostId, event.target)?.workspaceId;
      if (!workspaceId || !this.travelBy(workspaceId, step)) return;
      event.preventDefault(); event.stopImmediatePropagation(); return;
    }
    if (event.key === 'F2' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      const binding = this.binding(event); if (!binding) return;
      event.preventDefault(); event.stopImmediatePropagation(); void this.rename(binding); return;
    }
    if (event.key !== 'F12' || event.altKey || event.ctrlKey || event.metaKey) return;
    const binding = this.binding(event);
    const surface = binding ? undefined : surfaceAt(this.hostId, event.target), clicked = surface && this.diffClicks.get(surface.root);
    const marked = binding || surface ? undefined : this.markedClick(event.target);
    if (!binding && !clicked && !marked) return;
    event.preventDefault(); event.stopImmediatePropagation();
    const kind = event.shiftKey ? 'references' : 'definition';
    void (binding ? this.navigate(binding, kind) : clicked ? this.navigateDiff({ ...clicked, surface: surface! }, kind) : this.navigateMarked(marked!, kind));
  };
  private markedClick(target: EventTarget | null) {
    const scope = markedScope(this.hostId, target);
    if (scope) return this.markedClicks.get(scope.root);
    return target === document.body && this.lastMarked?.root.isConnected ? this.lastMarked : undefined;
  }
  // Cmd/Ctrl-click in the diff looks up a definition; a plain click marks the character F12 looks up. Paseo starts its
  // text selection on pointerdown, so this listens there.
  private diffPointer = (event: PointerEvent) => {
    this.claimed = false;
    if (event.button !== 0) return;
    const surface = surfaceAt(this.hostId, event.target); if (!surface) { this.markedPointer(event); return; }
    const point = diffPoint(surface, event.clientX, event.clientY);
    if (!(event.metaKey || event.ctrlKey)) { if (point) this.diffClicks.set(surface.root, point); else this.diffClicks.delete(surface.root); return; }
    if (!point?.over) return;
    event.preventDefault(); event.stopImmediatePropagation(); void this.navigateDiff(point, 'definition');
  };
  // In marked code the plugin's own handlers may act on a click, so a Cmd/Ctrl-click on a word is taken from them.
  private markedPointer(event: PointerEvent) {
    const line = markedAt(this.hostId, event.target), point = line && markedPoint(line, event.clientX, event.clientY);
    if (!line) return;
    if (!(event.metaKey || event.ctrlKey)) {
      if (point?.over) { this.markedClicks.set(line.root, point); this.lastMarked = point; } else this.markedClicks.delete(line.root);
      return;
    }
    if (!point?.over || !wordAt(point.text, point.character)) return;
    this.claimed = true; event.preventDefault(); event.stopImmediatePropagation(); void this.navigateMarked(point, 'definition');
  }
  private click = (event: MouseEvent) => {
    if (!this.claimed) return;
    this.claimed = false; event.preventDefault(); event.stopImmediatePropagation();
  };
  private mouse = (event: MouseEvent) => {
    if (this.claimed && event.button === 0) { event.preventDefault(); event.stopImmediatePropagation(); return; }
    if (event.button === 3 || event.button === 4) {
      const workspaceId = this.binding(event)?.pane.workspaceId ?? surfaceAt(this.hostId, event.target)?.pane.workspaceId ?? markedScope(this.hostId, event.target)?.workspaceId;
      this.sidePress = workspaceId ? event.button : undefined; if (!workspaceId) return;
      event.preventDefault(); event.stopImmediatePropagation(); this.travelBy(workspaceId, event.button === 3 ? -1 : 1); return;
    }
    if (event.button !== 0 || !(event.metaKey || event.ctrlKey)) return;
    const binding = this.binding(event); if (!binding) return;
    const offset = binding.view.posAtCoords({ x: event.clientX, y: event.clientY }); if (offset === null) return;
    binding.view.dispatch({ selection: { anchor: offset } });
    event.preventDefault(); event.stopImmediatePropagation(); void this.navigate(binding, 'definition');
  };
  // Browsers navigate their own history on the side buttons' mouseup unless it is cancelled.
  private mouseUp = (event: MouseEvent) => {
    if (this.claimed && event.button === 0) { event.preventDefault(); event.stopImmediatePropagation(); return; }
    if (event.button === this.sidePress) { this.sidePress = undefined; event.preventDefault(); }
  };
  private async destination(pane: Pane, target: SymbolTarget) {
    if (this.stopped) return;
    const found = new Promise<Binding>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const stop = () => { observer.disconnect(); clearTimeout(timer); this.pending.delete(cancel); };
      const cancel = () => { stop(); reject(new Error('Native navigation stopped.')); };
      const check = () => {
        const binding = nativeEditors(this.hostId, pane.workspaceId).find(binding => binding.path === target.path && binding.element.getClientRects().length > 0 && getComputedStyle(binding.element).visibility !== 'hidden');
        if (binding) { stop(); resolve(binding); }
      };
      const observer = new MutationObserver(check); observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'hidden', 'data-state'] });
      this.pending.add(cancel); timer = setTimeout(() => { stop(); reject(new Error('Paseo did not expose the destination editor. Native adapter may need updating.')); }, 5000);
      pane.openFileInWorkspace({ location: { path: target.path, lineStart: target.range.start.line + 1, lineEnd: target.range.end.line + 1 }, disposition: 'main' });
      // React commits/effects run before the next task, including an already mounted destination.
      setTimeout(check, 0);
    });
    const binding = await found;
    const offset = (point: Target['range']['start']) => {
      if (point.line >= binding.view.state.doc.lines) throw new Error('Destination changed; rerun navigation.');
      const line = binding.view.state.doc.line(point.line + 1);
      if (point.character > line.length) throw new Error('Destination changed; rerun navigation.');
      return line.from + point.character;
    };
    const [anchor, head] = target.name ? nameRange(binding.view.state.sliceDoc(), offset(target.range.start), offset(target.range.end), target.name) : [offset(target.range.start), offset(target.range.end)];
    // Centered like Paseo's own open-at-line scroll, which a plain scrollIntoView would replace with the nearest edge.
    const scroll = (binding.view.constructor as typeof EditorView).scrollIntoView(anchor, { y: 'center' });
    binding.view.dispatch({ selection: { anchor, head }, effects: scroll }); binding.view.focus();
    return binding;
  }
  private async openTarget(pane: Pane, origin: () => Target, target: Target) {
    if (this.stopped || this.busy) return;
    this.busy = true;
    try {
      const current = nativeEditors(this.hostId, pane.workspaceId).find(binding => binding.view.hasFocus)
        ?? nativeEditors(this.hostId, pane.workspaceId).find(binding => binding.element.getClientRects().length > 0);
      await (current ? this.jump(current.pane, target, this.location(current)) : this.jump(pane, target, origin()));
    } finally { this.busy = false; }
  }
  // A symbol picked in the outline or the symbol dialog opens like a definition and joins the jump history.
  async reveal(source: Binding, target: SymbolTarget) {
    if (this.stopped || this.busy) return;
    this.busy = true;
    try { await this.jump(source.pane, target, this.location(source)); }
    catch (error) { if (!this.stopped) this.notify(error instanceof Error ? error.message : String(error), true); }
    finally { this.busy = false; }
  }
  // The symbol dialog. The picked symbol opens like a definition from `source`, or from any visible editor of the
  // workspace; with no editor open, `openFile` opens it.
  async goToSymbol(workspaceId: string, source: Binding | undefined, options: PickerOptions, openFile?: (target: Target) => void) {
    if (this.stopped || this.busy) return;
    this.busy = true;
    try {
      const picker = symbolPicker(options, kindFilter(this.hostId), this.colors); this.pending.add(picker.cancel);
      let target: SymbolTarget | null;
      try { target = await picker.result; } finally { this.pending.delete(picker.cancel); }
      if (!target || this.stopped) return;
      const from = source?.element.isConnected ? source : nativeEditors(this.hostId, workspaceId).find(binding => binding.element.getClientRects().length > 0);
      if (from) await this.jump(from.pane, target, this.location(from)); else openFile?.(target);
    } catch (error) { if (!this.stopped) this.notify(error instanceof Error ? error.message : String(error), true); }
    finally { this.busy = false; }
  }
  private location(binding: Binding): Target {
    const point = (offset: number) => { const line = binding.view.state.doc.lineAt(offset); return { line: line.number - 1, character: offset - line.from }; };
    const selection = binding.view.state.selection.main;
    return { path: binding.path, range: { start: point(selection.anchor), end: point(selection.head) } };
  }
  // `origin` is where the jump starts, which history returns to; from the diff it is the file and line clicked there.
  private async jump(pane: Pane, target: SymbolTarget, origin: Target) {
    if (this.stopped) return;
    await this.destination(pane, target);
    if (this.stopped) return;
    const workspaceId = pane.workspaceId;
    setHistory(this.hostId, workspaceId, appendHistory(getHistory(this.hostId, workspaceId), origin, target,
      index => { void this.travel(pane, index); }));
  }
  private async travel(pane: Pane, index: number) {
    const workspaceId = pane.workspaceId, history = getHistory(this.hostId, workspaceId);
    if (this.stopped || this.busy || !history || index < 0 || index >= history.targets.length || index === history.index) return;
    this.busy = true;
    try {
      const current = nativeEditors(this.hostId, workspaceId).find(binding => binding.view.hasFocus);
      const targets = [...history.targets];
      if (current) targets[history.index] = this.location(current);
      await this.destination(current?.pane ?? pane, targets[index]);
      if (!this.stopped) setHistory(this.hostId, workspaceId, { ...history, targets, index });
    } catch (error) { if (!this.stopped) this.notify(String(error), true); }
    finally { this.busy = false; }
  }
  async rename(source: Binding) {
    if (this.stopped || this.busy) return;
    this.busy = true;
    try {
      const workspaceId = source.pane.workspaceId;
      const initial = nativeEditors(this.hostId, workspaceId).map(binding => ({ binding, doc: binding.view.state.doc }));
      const unchanged = () => {
        if (this.stopped || initial.some(({ binding, doc }) => !binding.element.isConnected || binding.view.state.doc !== doc)) throw new Error('Editor changed during rename. Retry rename.');
      };
      const head = source.view.state.selection.main.head, line = source.view.state.doc.lineAt(head);
      const position = { line: line.number - 1, character: head - line.from };
      const request = (newName?: string) => this.api.rename({ workspaceId, editorId: this.editorId, path: source.path, buffers: editorBuffers(source), position, newName });
      this.sessions.add(workspaceId);
      const prepared = await request(); unchanged();
      const input = renameInput(prepared.placeholder ?? '', this.colors); this.pending.add(input.cancel);
      let newName: string | null;
      try { newName = await input.result; } finally { this.pending.delete(input.cancel); }
      if (newName === null || newName === prepared.placeholder) return;
      unchanged();
      const plan = await request(newName); unchanged();
      if (!plan.files.length) { this.notify('No rename changes.'); return; }
      for (const file of plan.files) {
        const binding = await this.destination(source.pane, { path: file.path, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } });
        unchanged();
        if (!binding || binding.view.state.sliceDoc() !== file.text) throw new Error('A rename target changed. Retry rename.');
      }
      // Recompute after opening closed files so the server sees every target's native buffer.
      const result = await request(newName); unchanged();
      const bindings = nativeEditors(this.hostId, workspaceId);
      const transactions = result.files.flatMap(file => {
        const copies = bindings.filter(binding => binding.path === file.path);
        if (!copies.length || !plan.files.some(target => target.path === file.path)) throw new Error('Rename targets changed. Retry rename.');
        return copies.map(binding => ({ binding, doc: binding.view.state.doc, changes: renameChanges(file, binding.view.state.sliceDoc()) }));
      });
      if (result.files.length > 1) {
        setRenamePreview(this.hostId, workspaceId, result.files);
        const review = renameReview(result.files, () => this.openDiff(workspaceId), this.colors); this.pending.add(review.cancel);
        let confirmed: boolean;
        try { confirmed = await review.result; } finally { this.pending.delete(review.cancel); setRenamePreview(this.hostId, workspaceId); }
        if (!confirmed) return;
        unchanged();
        const current = nativeEditors(this.hostId, workspaceId).filter(binding => result.files.some(file => file.path === binding.path));
        if (current.length !== transactions.length || current.some(binding => !transactions.some(item => item.binding.view === binding.view))) throw new Error('Rename targets changed. Retry rename.');
      }
      // Validate all targets before dispatching any edit; dispatches run synchronously.
      for (const item of transactions) if (!item.binding.element.isConnected || item.binding.view.state.doc !== item.doc) throw new Error('A rename target changed. Retry rename.');
      for (const { binding, changes } of transactions) binding.view.dispatch({ changes, userEvent: 'input.rename' });
      source.view.focus();
      this.notify(`Renamed in ${result.files.length} file(s). Undo is per file.`);
    } catch (error) { if (!this.stopped) this.notify(error instanceof Error ? error.message : String(error), true); }
    finally { this.busy = false; }
  }
  async navigate(source: Binding, kind: 'definition' | 'references') {
    const state = source.view.state;
    const head = state.selection.main.head, line = state.doc.lineAt(head);
    const word = state.wordAt(head);
    await this.find({
      pane: source.pane, path: source.path, position: { line: line.number - 1, character: head - line.from }, symbol: word ? state.sliceDoc(word.from, word.to) : '',
      input: () => ({ buffers: editorBuffers(source) }), origin: () => this.location(source),
      unchanged: () => source.element.isConnected && source.view.state.doc === state.doc && source.view.state.selection.main.head === head,
    }, kind);
  }
  // The diff shows the file as Git sees it; the server reads it from disk unless an editor has it open, and refuses a
  // line that no longer matches.
  async navigateDiff(point: DiffPoint, kind: 'definition' | 'references') {
    const { pane } = point.surface, position = { line: point.line, character: point.character };
    const word = wordAt(point.cell.content, point.character);
    await this.find({
      pane, path: point.path, position, symbol: word ? point.cell.content.slice(word.from, word.to) : '',
      input: () => ({ buffers: workspaceBuffers(this.hostId, pane.workspaceId), disk: [point.path], shown: [{ line: point.line, text: point.cell.content }] }),
      origin: () => ({ path: point.path, range: { start: position, end: position } }), unchanged: () => true,
    }, kind);
  }
  // Marked code is looked up like a line of the diff. A jump opens through the Paseo pane around the code, or as a file
  // tab of its workspace when the code is not inside one.
  async navigateMarked(point: MarkedPoint, kind: 'definition' | 'references') {
    const position = { line: point.line, character: point.character }, word = wordAt(point.text, point.character);
    const found = nativePane(point.root);
    const pane: Pane = found && found.serverId === this.hostId && found.workspaceId === point.workspaceId ? found : {
      serverId: this.hostId, workspaceId: point.workspaceId, target: { kind: 'marked' },
      openFileInWorkspace: ({ location }) => {
        if (!this.openFile) throw new Error('Paseo cannot open files from here.');
        this.openFile(point.workspaceId, location.path, location.lineStart);
      },
    };
    await this.find({
      pane, path: point.path, position, symbol: word ? point.text.slice(word.from, word.to) : '',
      input: () => ({ buffers: workspaceBuffers(this.hostId, point.workspaceId), disk: [point.path], shown: [{ line: point.line, text: point.text }] }),
      origin: () => ({ path: point.path, range: { start: position, end: position } }), unchanged: () => true,
    }, kind);
  }
  private async find(source: { pane: Pane; path: string; position: Target['range']['start']; symbol: string; input(): Pick<Parameters<EditorApi['lookup']>[0], 'buffers' | 'disk' | 'shown'>; origin(): Target; unchanged(): boolean }, kind: 'definition' | 'references') {
    if (this.stopped || this.busy) return;
    this.busy = true; const request = ++this.request;
    const { pane, path, position, symbol } = source;
    const publish = (status: string, targets: Target[] = []) => {
      if (this.stopped || request !== this.request) return;
      setResults(this.hostId, pane.workspaceId, {
        title: `${kind === 'definition' ? 'Definitions' : 'References'}${symbol ? ` for “${symbol}”` : ''}`,
        source: `${path}:${position.line + 1}:${position.character + 1}`,
        status, targets,
        open: target => { void this.openTarget(pane, source.origin, target).catch(error => { publish(String(error)); this.notify(String(error), true); }); },
      });
    };
    try {
      publish(`Finding ${kind === 'definition' ? 'definition' : 'references'}…`);
      const input = source.input();
      this.sessions.add(pane.workspaceId);
      const response = await this.api.lookup({ workspaceId: pane.workspaceId, editorId: this.editorId, path, position, kind, ...input });
      if (this.stopped || request !== this.request) return;
      if (!source.unchanged()) { throw new Error('Editor changed during lookup; rerun navigation.'); }
      publish(`${response.targets.length} ${kind === 'definition' ? 'definition' : 'reference'} result(s).${response.omitted ? ` ${response.omitted} external, unavailable or excess targets omitted.` : ''}`, response.targets);
      if (response.targets.length === 1) await this.jump(pane, response.targets[0], source.origin());
      else if (response.targets.length > 1) this.openResults(pane.workspaceId);
      else this.notify(`No ${kind === 'definition' ? 'definition' : 'references'} found.${response.omitted ? ` ${response.omitted} targets outside the workspace or unavailable.` : ''}`);
    } catch (error) { if (!this.stopped && request === this.request) { const message = error instanceof Error ? error.message : String(error); publish(message); this.notify(message, true); } }
    finally { this.busy = false; }
  }
  async dispose() {
    this.stopped = true; this.request++; for (const cancel of [...this.pending]) cancel();
    document.removeEventListener('keydown', this.key, true); document.removeEventListener('pointerdown', this.diffPointer, true); document.removeEventListener('mousedown', this.mouse, true); document.removeEventListener('mouseup', this.mouseUp, true); document.removeEventListener('click', this.click, true);
    clearResults(this.hostId);
    await Promise.all([...this.sessions].map(workspaceId => this.api.release({ workspaceId, editorId: this.editorId }).catch(() => {})));
  }
}
