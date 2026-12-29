import type { EditorView } from '@codemirror/view';
import type { PluginTheme } from '@getpaseo/plugin';
import { appendCode, editorHighlighter, type CodeHighlighter } from './tooltip-code.ts';
import { appendMarkdown } from './markdown.ts';
import { Completions } from './completion.ts';
import { nativeEditors, editorBuffers, type Binding } from './native.ts';
import { diffLayer, diffSurfaces, inDiff, surfaceAt, workspaceBuffers } from './diff.ts';
import { diffPoint, rangeBoxes, shownLines, visibleFiles, wordAt, type DiffModel, type DiffPoint, type DiffSurface } from './diff-layout.ts';
import { lineSpan, markedAt, markedFiles, markedLines, markedPoint, shownOf, textRange, type MarkedLine } from './marked.ts';
import { positionOffset, type Diagnostic, type EditorApi, type ShownLine, type Signature, type Target, type TooltipBlock } from '../shared/contracts.ts';

export type IntelligenceColors = Pick<PluginTheme['colors'], 'border' | 'surface0' | 'foreground' | 'accent'>;
type Link = { binding: Binding; doc: EditorView['state']['doc']; from: number; to: number; found: boolean };
type RecordState = { binding: Binding; doc: EditorView['state']['doc']; changed: number; checked: number; pending: boolean; error?: string; diagnostics: Diagnostic[] };
// Diagnostics of a file that a diff shows, kept only on the lines it shows that still match the file.
type DiffRecord = { workspaceId: string; path: string; model?: DiffModel; shown: ShownLine[]; signature: string; checked: number; pending: boolean; error?: string; diagnostics: Diagnostic[] };
// The same for a file that another plugin's marked code shows, per root.
type MarkedRecord = DiffRecord & { root: HTMLElement };
// A word on a line that a diff or marked code shows, looked up like the text of an editor.
type ShownLink = { path: string; line: number; from: number; to: number; text: string; found: boolean };
// The uses of the symbol under an editor's caret, as offsets in `doc`, and of the symbol clicked last in a diff.
type Uses = { binding: Binding; doc: EditorView['state']['doc']; ranges: { from: number; to: number }[] };
type DiffUses = { root: HTMLElement; workspaceId: string; path: string; signature: string; ranges: Target['range'][] };
type ShownPoint = { workspaceId: string; path: string; line: number; character: number; text: string };
type DiffLink = ShownLink & { root: HTMLElement; scroll: HTMLElement; cursor: string };
type MarkedLink = ShownLink & { element: HTMLElement };
const severityColor = (severity: number, accent: string) => severity === 1 ? '#ed6666' : severity === 2 ? '#d6a642' : accent;
function covers(range: Target['range'], line: number, character: number) {
  return (line > range.start.line || (line === range.start.line && character >= range.start.character)) && (line < range.end.line || (line === range.end.line && character <= range.end.character));
}

// DOM ranges of the text between two offsets, as far as the editor renders it.
function visibleRanges(view: EditorView, from: number, to: number) {
  return view.visibleRanges.flatMap(visible => {
    const start = Math.max(from, visible.from), end = Math.min(to, visible.to);
    if (start >= end) return [];
    const a = view.domAtPos(start), b = view.domAtPos(end), range = document.createRange();
    range.setStart(a.node, a.offset); range.setEnd(b.node, b.offset);
    return [range];
  });
}
// Browser highlights style rendered text without adding a second CodeMirror runtime to the host state.
export class Intelligence {
  private records = new Map<EditorView, RecordState>();
  private id = `paseo-lsp-${Math.random().toString(36).slice(2)}`;
  private style = document.createElement('style');
  private tooltip = document.createElement('div');
  private stopped = false;
  private completions: Completions;
  private hoverTimer?: ReturnType<typeof setTimeout>;
  private frame = 0;
  private hoverRequest = 0;
  private signatureContext?: { binding: Binding; doc: EditorView['state']['doc']; head: number; changed: number; requested: boolean; marked: boolean };
  private uses?: Uses;
  private diffUses?: DiffUses;
  private signaturePending = false;
  private workspaces = new Set<string>();
  private pointer?: { x: number; y: number; target: EventTarget | null };
  private link?: Link;
  private diffRecords = new Map<string, DiffRecord>();
  // The files that diffs show in each workspace. Every request of this editor sends them, so the session keeps them
  // open instead of closing them whenever an editor's request leaves them out.
  private diffFiles = new Map<string, string[]>();
  private diffModels = new WeakMap<HTMLElement, DiffModel>();
  private diffLink?: DiffLink;
  private diffFrame = 0;
  private markedRecords = new Map<string, MarkedRecord>();
  private markedRoots = new Set<HTMLElement>();
  private rootIds = new WeakMap<HTMLElement, number>();
  private nextRoot = 0;
  private markedLink?: MarkedLink;
  private colors: IntelligenceColors;
  private timer: ReturnType<typeof setInterval>;
  private observer: MutationObserver;
  constructor(private api: EditorApi, private hostId: string, private editorId: string, colors: IntelligenceColors, private notify: (message: string, error?: boolean) => void) {
    this.colors = colors;
    this.completions = new Completions(hostId, editorId, () => this.api, workspace => this.workspaces.add(workspace), (message, error) => this.notify(message, error), workspace => this.disk(workspace));
    document.head.append(this.style);
    this.tooltip.id = this.id; this.tooltip.dataset.lspTooltip = ''; this.tooltip.setAttribute('role', 'tooltip');
    document.body.append(this.tooltip); this.update(api, colors, notify); this.hide();
    document.addEventListener('mousemove', this.mouse, true);
    document.addEventListener('pointerdown', this.press, true);
    document.addEventListener('keydown', this.key, true);
    document.addEventListener('keyup', this.keyUp, true);
    document.addEventListener('scroll', this.scroll, true);
    window.addEventListener('blur', this.clearLink);
    this.observer = new MutationObserver(() => { if (!this.frame) this.frame = requestAnimationFrame(() => { this.frame = 0; this.paint(); }); });
    this.observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    this.timer = setInterval(() => this.tick(), 250); this.tick();
  }
  update(api: EditorApi, colors: IntelligenceColors, notify: (message: string, error?: boolean) => void) {
    this.api = api; this.notify = notify; this.colors = colors;
    this.style.textContent = `::highlight(${this.id}-link) { text-decoration: underline; text-underline-offset: 3px; }
::highlight(${this.id}-uses) { background-color: color-mix(in srgb, ${colors.accent} 22%, transparent); }
[data-testid="file-source-editor"][data-lsp-link] .cm-content { cursor: pointer; }
[data-lsp-line][data-lsp-link] { cursor: pointer; }
` + [1, 2, 3, 4].map(severity => `::highlight(${this.id}-${severity}) { text-decoration: underline wavy ${severity === 1 ? '#ed6666' : severity === 2 ? '#d6a642' : colors.accent}; text-underline-offset: 3px; }`).join('\n') + `
[data-testid="file-source-editor"] .cm-tooltip-autocomplete {background:${colors.surface0};color:${colors.foreground};border-color:${colors.border}}
[data-testid="file-source-editor"] .cm-tooltip-autocomplete > ul > li[aria-selected="true"] {background:${colors.accent};color:${colors.surface0}}
#${this.id} code {font:inherit}
#${this.id} [data-markdown] {white-space:normal;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
#${this.id} [data-markdown] :is(p,ul,ol,pre,blockquote,h1,h2,h3,h4,h5,h6) {margin:0 0 6px}
#${this.id} [data-markdown] > :last-child {margin-bottom:0}
#${this.id} [data-markdown] :is(ul,ol) {padding-left:20px}
#${this.id} [data-markdown] :is(h1,h2,h3,h4,h5,h6) {font-size:1em;font-weight:600}
#${this.id} [data-markdown] hr {border:0;border-top:1px solid ${colors.border};margin:6px 0}
#${this.id} [data-markdown] blockquote {padding-left:8px;border-left:2px solid ${colors.border}}
#${this.id} [data-markdown] code {font-family:var(--lsp-code-font)}
#${this.id} [data-markdown] :not(pre) > code {padding:0 3px;border-radius:3px;background:color-mix(in srgb,${colors.foreground} 8%,transparent)}
#${this.id} [data-markdown] pre {white-space:pre-wrap}
#${this.id} [data-markdown] a {color:${colors.accent};text-decoration:underline}
#${this.id} .tok-keyword {color:color-mix(in srgb,#b06acb 75%,${colors.foreground})}
#${this.id} .tok-typeName, #${this.id} .tok-className {color:color-mix(in srgb,#399b93 75%,${colors.foreground})}
#${this.id} .tok-string, #${this.id} .tok-string2 {color:color-mix(in srgb,#b17d3d 75%,${colors.foreground})}
#${this.id} .tok-number, #${this.id} .tok-bool {color:color-mix(in srgb,#69983c 75%,${colors.foreground})}
#${this.id} .tok-comment {color:color-mix(in srgb,#808080 75%,${colors.foreground});font-style:italic}
#${this.id} .tok-operator {color:${colors.accent}}
#${this.id} .tok-variableName, #${this.id} .tok-function, #${this.id} .tok-variableName.tok-definition {color:color-mix(in srgb,#4d95cc 75%,${colors.foreground})}
`;
    this.tooltip.style.cssText = `display:none;position:fixed;z-index:100000;max-width:min(600px,calc(100vw - 16px));max-height:40vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;padding:8px;border:1px solid ${colors.border};border-radius:4px;background:${colors.surface0};color:${colors.foreground};font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;box-shadow:0 2px 10px #0004`;
  }
  // The outline and symbol search share this editor's sessions, so they start no servers of their own. A search
  // without an open editor is not tracked here, since the next tick would release the servers it just started.
  symbols(binding: Binding) {
    this.workspaces.add(binding.pane.workspaceId);
    return this.api.symbols({ workspaceId: binding.pane.workspaceId, editorId: this.editorId, path: binding.path, buffers: editorBuffers(binding), disk: this.disk(binding.pane.workspaceId) });
  }
  workspaceSymbols(workspaceId: string, query: string) {
    const bindings = nativeEditors(this.hostId, workspaceId);
    if (bindings.length) this.workspaces.add(workspaceId);
    return this.api.workspaceSymbols({ workspaceId, editorId: this.editorId, query, buffers: bindings.length ? editorBuffers(bindings[0], bindings) : [], disk: this.disk(workspaceId) });
  }
  // The servers that workspace searches use and that are still loading, until the returned function stops it.
  watchLoading(workspaceId: string, onChange: (loading: string[]) => void) {
    return this.api.watchLoading?.({ workspaceId, editorId: this.editorId }, onChange) ?? (() => {});
  }
  // The diff files of a workspace, with `path` first when given.
  private disk(workspaceId: string, path?: string) {
    const paths = [...new Set([...path ? [path] : [], ...this.diffFiles.get(workspaceId) ?? []])].slice(0, 30);
    return paths.length ? paths : undefined;
  }
  private hide() { this.hoverRequest++; clearTimeout(this.hoverTimer); this.tooltip.style.display = 'none'; }
  private key = (event: KeyboardEvent) => {
    this.hide();
    if (event.key === 'Escape') this.clearDiffUses();
    if (event.key === 'Control' || event.key === 'Meta') this.updateLink(); else this.clearLink();
    if (event.ctrlKey && event.shiftKey && event.code === 'Space' && !event.altKey && !event.metaKey) {
      const binding = nativeEditors(this.hostId).find(item => item.element.contains(event.target as Node));
      if (binding) {
        event.preventDefault(); event.stopImmediatePropagation();
        this.signatureContext = { binding, doc: binding.view.state.doc, head: binding.view.state.selection.main.head, changed: 0, requested: false, marked: false };
      }
    }
  };
  private keyUp = (event: KeyboardEvent) => { if (event.key === 'Control' || event.key === 'Meta') this.clearLink(); };
  // Ctrl/Cmd+hover underlines the word under the pointer once a definition resolves, like a link that Ctrl/Cmd+click follows.
  private updateLink() {
    const pointer = this.pointer;
    const surface = pointer && inDiff(pointer.target) ? surfaceAt(this.hostId, pointer.target) : undefined;
    if (surface) { this.updateDiffLink(surface, pointer!); return; }
    const marked = pointer && markedAt(this.hostId, pointer.target);
    if (marked) { this.updateMarkedLink(marked, pointer!); return; }
    const binding = pointer && nativeEditors(this.hostId).find(item => item.element.contains(pointer.target as Node));
    const offset = binding?.view.posAtCoords({ x: pointer!.x, y: pointer!.y });
    const word = binding && offset != null ? binding.view.state.wordAt(offset) : null;
    const start = word && binding!.view.coordsAtPos(word.from, 1), end = word && binding!.view.coordsAtPos(word.to, -1);
    // posAtCoords snaps to the nearest text, so require the pointer to be over the word itself.
    if (!binding || !word || !start || !end || pointer!.x < start.left || pointer!.x > end.right || pointer!.y < start.top || pointer!.y > end.bottom) { this.clearLink(); return; }
    const doc = binding.view.state.doc;
    if (this.link?.binding.view === binding.view && this.link.doc === doc && this.link.from === word.from && this.link.to === word.to) return;
    this.clearLink();
    const link: Link = { binding, doc, from: word.from, to: word.to, found: false };
    this.link = link;
    void this.resolveLink(link);
  }
  private async resolveLink(link: Link) {
    await new Promise(resolve => setTimeout(resolve, 100));
    if (this.stopped || this.link !== link) return;
    const { binding, doc, from } = link;
    const siblings = nativeEditors(this.hostId, binding.pane.workspaceId), docs = siblings.map(item => item.view.state.doc);
    try {
      const line = doc.lineAt(from);
      this.workspaces.add(binding.pane.workspaceId);
      const response = await this.api.lookup({ kind: 'definition', workspaceId: binding.pane.workspaceId, editorId: this.editorId, path: binding.path, buffers: editorBuffers(binding, siblings), position: { line: line.number - 1, character: from - line.from }, disk: this.disk(binding.pane.workspaceId) });
      if (this.stopped || this.link !== link || binding.view.state.doc !== doc || siblings.some((item, index) => item.view.state.doc !== docs[index]) || !response.targets.length) return;
      link.found = true; binding.element.dataset.lspLink = ''; this.paintLink();
    } catch { /* A symbol without a definition simply stays plain. */ }
  }
  // In the diff, the word under the pointer and its definition come from the diff's layout instead of an editor.
  private updateDiffLink(surface: DiffSurface, pointer: { x: number; y: number }) {
    const point = diffPoint(surface, pointer.x, pointer.y), word = point?.over ? wordAt(point.cell.content, point.character) : undefined;
    if (!point || !word) { this.clearLink(); return; }
    const current = this.diffLink;
    if (current && current.root === surface.root && current.path === point.path && current.line === point.line && current.from === word.from && current.text === point.cell.content) return;
    this.clearLink();
    const link: DiffLink = { root: surface.root, scroll: surface.scroll, cursor: surface.scroll.style.cursor, path: point.path, line: point.line, from: word.from, to: word.to, text: point.cell.content, found: false };
    this.diffLink = link;
    void this.resolveDiffLink(link, surface.pane.workspaceId);
  }
  // In marked code, the word comes from the line's text and is underlined with a highlight like an editor's.
  private updateMarkedLink(line: MarkedLine, pointer: { x: number; y: number }) {
    const point = markedPoint(line, pointer.x, pointer.y), word = point?.over ? wordAt(point.text, point.character) : undefined;
    if (!point || !word) { this.clearLink(); return; }
    const current = this.markedLink;
    if (current && current.element === point.element && current.from === word.from && current.text === point.text) return;
    this.clearLink();
    const link: MarkedLink = { element: point.element, path: point.path, line: point.line, from: word.from, to: word.to, text: point.text, found: false };
    this.markedLink = link;
    void this.resolveShownLink(link, point.workspaceId, () => this.markedLink, () => { link.element.dataset.lspLink = ''; this.paintLink(); });
  }
  private resolveDiffLink(link: DiffLink, workspaceId: string) {
    return this.resolveShownLink(link, workspaceId, () => this.diffLink, () => { link.scroll.style.cursor = 'pointer'; this.paintDiffs(); });
  }
  private async resolveShownLink(link: ShownLink, workspaceId: string, current: () => ShownLink | undefined, found: () => void) {
    await new Promise(resolve => setTimeout(resolve, 100));
    if (this.stopped || current() !== link) return;
    try {
      this.workspaces.add(workspaceId);
      const response = await this.api.lookup({ kind: 'definition', workspaceId, editorId: this.editorId, path: link.path, buffers: workspaceBuffers(this.hostId, workspaceId), position: { line: link.line, character: link.from }, disk: this.disk(workspaceId, link.path), shown: [{ line: link.line, text: link.text }] });
      if (this.stopped || current() !== link || !response.targets.length) return;
      link.found = true; found();
    } catch { /* A symbol without a definition simply stays plain. */ }
  }
  private clearLink = () => {
    if (this.diffLink) { this.diffLink.scroll.style.cursor = this.diffLink.cursor; const found = this.diffLink.found; this.diffLink = undefined; if (found) this.paintDiffs(); }
    if (this.markedLink) { delete this.markedLink.element.dataset.lspLink; this.markedLink = undefined; CSS.highlights?.delete(`${this.id}-link`); }
    if (!this.link) return;
    delete this.link.binding.element.dataset.lspLink; this.link = undefined; CSS.highlights?.delete(`${this.id}-link`);
  };
  private paintLink() {
    if (this.stopped || !CSS.highlights || typeof Highlight === 'undefined') return;
    const link = this.link;
    if (link && (!link.binding.element.isConnected || link.binding.view.state.doc !== link.doc)) { this.clearLink(); return; }
    const marked = this.markedLink, ranges: Range[] = [];
    if (link?.found) try {
      const a = link.binding.view.domAtPos(link.from), b = link.binding.view.domAtPos(link.to);
      const range = document.createRange(); range.setStart(a.node, a.offset); range.setEnd(b.node, b.offset); ranges.push(range);
    } catch { /* The editor's DOM changed under the link; the next paint draws it again. */ }
    if (marked?.found && marked.element.isConnected && marked.element.textContent === marked.text) { const range = textRange(marked.element, marked.from, marked.to); if (range) ranges.push(range); }
    if (ranges.length) CSS.highlights.set(`${this.id}-link`, new Highlight(...ranges)); else CSS.highlights.delete(`${this.id}-link`);
  }
  private scroll = (event: Event) => {
    // The diff updates a file's horizontal scroll in its own handler, after this one, so its marks follow a frame later.
    if (inDiff(event.target)) { this.hide(); this.clearLink(); cancelAnimationFrame(this.diffFrame); this.diffFrame = requestAnimationFrame(() => { this.diffFrame = 0; this.paintDiffs(); }); return; }
    if (event.target instanceof Node && [...this.markedRoots].some(root => root.contains(event.target as Node) || (event.target as Node).contains(root))) { this.hide(); this.clearLink(); }
    if (event.target !== document && ![...this.records.values()].some(({ binding }) => event.target instanceof Node && (binding.element.contains(event.target) || event.target.contains(binding.element)))) return;
    this.hide(); this.clearLink(); this.paint();
  };
  private mouse = (event: MouseEvent) => {
    if (this.tooltip.contains(event.target as Node)) return;
    this.hide();
    this.pointer = { x: event.clientX, y: event.clientY, target: event.target };
    if (event.ctrlKey || event.metaKey) { this.updateLink(); return; }
    this.clearLink();
    const surface = inDiff(event.target) ? surfaceAt(this.hostId, event.target) : undefined;
    if (surface) { this.diffMouse(surface, event); return; }
    const marked = markedAt(this.hostId, event.target);
    if (marked) { this.markedMouse(marked, event); return; }
    const binding = nativeEditors(this.hostId).find(item => item.element.contains(event.target as Node));
    const record = binding && this.records.get(binding.view);
    if (!binding || !record || record.doc !== binding.view.state.doc) return;
    const offset = binding.view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (offset === null) return;
    const items = record.diagnostics.filter(item => { try { return positionOffset(record.doc.toString(), item.range.start) <= offset && positionOffset(record.doc.toString(), item.range.end) >= offset; } catch { return false; } });
    const request = this.hoverRequest;
    const doc = binding.view.state.doc;
    this.hoverTimer = setTimeout(() => {
      if (items.length) this.showTooltip(diagnosticText(items), event.clientX, event.clientY, editorFont(binding));
      else void this.hover(binding, offset, doc, request, event.clientX, event.clientY);
    }, 250);
  };
  private diffMouse(surface: DiffSurface, event: MouseEvent) {
    const point = diffPoint(surface, event.clientX, event.clientY);
    if (!point?.over) return;
    const items = (this.diffRecords.get(`${surface.pane.workspaceId}\n${point.path}`)?.diagnostics ?? []).filter(item => covers(item.range, point.line, point.character));
    const request = this.hoverRequest;
    this.hoverTimer = setTimeout(() => {
      if (items.length) this.showTooltip(diagnosticText(items), event.clientX, event.clientY, diffFont(surface));
      else void this.shownHover({ workspaceId: surface.pane.workspaceId, path: point.path, line: point.line, character: point.character, text: point.cell.content }, request, event.clientX, event.clientY, diffFont(surface));
    }, 250);
  }
  private markedMouse(line: MarkedLine, event: MouseEvent) {
    const point = markedPoint(line, event.clientX, event.clientY);
    if (!point?.over) return;
    const items = (this.markedRecords.get(this.markedKey(point.root, point.workspaceId, point.path))?.diagnostics ?? []).filter(item => covers(item.range, point.line, point.character));
    const request = this.hoverRequest, font = getComputedStyle(point.element).fontFamily || 'monospace';
    this.hoverTimer = setTimeout(() => {
      if (items.length) this.showTooltip(diagnosticText(items), event.clientX, event.clientY, font);
      else void this.shownHover(point, request, event.clientX, event.clientY, font);
    }, 250);
  }
  private async shownHover(point: ShownPoint, request: number, x: number, y: number, font: string) {
    const { workspaceId } = point, editor = nativeEditors(this.hostId)[0];
    try {
      this.workspaces.add(workspaceId);
      const response = await this.api.inspect({ kind: 'hover', workspaceId, editorId: this.editorId, path: point.path, buffers: workspaceBuffers(this.hostId, workspaceId), position: { line: point.line, character: point.character }, disk: this.disk(workspaceId, point.path), shown: [{ line: point.line, text: point.text }] });
      // Tooltip code takes its highlight classes from an editor's state; without an open editor the bundled parsers color it.
      const highlighter = response.hover && editor ? await editorHighlighter(() => editor.view.state) : undefined;
      if (this.stopped || request !== this.hoverRequest || !response.hover) return;
      this.showTooltip('', x, y, font);
      this.appendBlocks(response.hover, highlighter);
      this.positionTooltip(x, y);
    } catch { /* Background mouseovers must not interrupt reading the diff or produce repeated error toasts. */ }
  }
  private showTooltip(text: string, x: number, y: number, font: string) {
    this.tooltip.style.fontFamily = font;
    this.tooltip.style.setProperty('--lsp-code-font', this.tooltip.style.fontFamily);
    this.tooltip.dataset.lspTooltip = ''; this.tooltip.textContent = text; this.tooltip.style.display = 'block';
    this.positionTooltip(x, y);
  }
  private positionTooltip(x: number, y: number) {
    this.tooltip.style.left = `${Math.max(8, Math.min(x, innerWidth - this.tooltip.offsetWidth - 8))}px`;
    this.tooltip.style.top = `${Math.max(8, Math.min(y + 18, innerHeight - this.tooltip.offsetHeight - 8))}px`;
  }
  private async hover(binding: Binding, offset: number, doc: EditorView['state']['doc'], request: number, x: number, y: number) {
    const siblings = nativeEditors(this.hostId, binding.pane.workspaceId), docs = siblings.map(item => item.view.state.doc);
    try {
      const line = doc.lineAt(offset);
      const response = await this.api.inspect({ kind: 'hover', workspaceId: binding.pane.workspaceId, editorId: this.editorId, path: binding.path, buffers: editorBuffers(binding, siblings), position: { line: line.number - 1, character: offset - line.from }, disk: this.disk(binding.pane.workspaceId) });
      const highlighter = response.hover ? await editorHighlighter(() => binding.view.state) : undefined;
      if (this.stopped || request !== this.hoverRequest || binding.view.state.doc !== doc || siblings.some((item, index) => item.view.state.doc !== docs[index])) return;
      if (response.hover) {
        this.showTooltip('', x, y, editorFont(binding));
        this.appendBlocks(response.hover, highlighter);
        this.positionTooltip(x, y);
      }
    } catch { /* Background mouseovers must not interrupt editing or produce repeated error toasts. */ }
  }
  // Code and plain text keep the editor font; Markdown prose uses the UI font, with code spans in the editor font.
  private appendBlocks(blocks: TooltipBlock[], highlighter?: CodeHighlighter) {
    for (const block of blocks) {
      const element = document.createElement(block.language ? 'code' : 'div'); element.style.display = 'block'; element.style.marginBottom = '6px';
      if (block.language) appendCode(element, block.text, block.language, highlighter);
      else if (block.markdown) { element.dataset.markdown = ''; appendMarkdown(element, block.text, (code, text, language) => appendCode(code, text, language, highlighter)); }
      else element.textContent = block.text;
      this.tooltip.append(element);
    }
  }
  private async signature(context: NonNullable<Intelligence['signatureContext']>) {
    this.signaturePending = true; context.requested = true;
    const request = ++this.hoverRequest;
    const { binding, doc, head } = context;
    const siblings = nativeEditors(this.hostId, binding.pane.workspaceId), docs = siblings.map(item => item.view.state.doc);
    try {
      const line = doc.lineAt(head);
      const response = await this.api.inspect({ kind: 'signature', workspaceId: binding.pane.workspaceId, editorId: this.editorId, path: binding.path, buffers: editorBuffers(binding, siblings), position: { line: line.number - 1, character: head - line.from }, disk: this.disk(binding.pane.workspaceId) });
      const highlighter = response.signature ? await editorHighlighter(() => binding.view.state) : undefined;
      if (this.stopped || request !== this.hoverRequest || !binding.view.hasFocus || doc !== binding.view.state.doc || head !== binding.view.state.selection.main.head || siblings.some((item, index) => item.view.state.doc !== docs[index])) return;
      const coords = binding.view.coordsAtPos(head);
      if (response.signature && coords) this.showSignature(response.signature, coords.left, coords.bottom, binding, highlighter);
    } catch { /* Unsupported or unavailable signature help must not interrupt typing. */ }
    finally { this.signaturePending = false; }
  }
  private async findUses(context: NonNullable<Intelligence['signatureContext']>) {
    context.marked = true;
    const { binding, doc, head } = context;
    if (!binding.view.state.wordAt(head)) return;
    const siblings = nativeEditors(this.hostId, binding.pane.workspaceId), docs = siblings.map(item => item.view.state.doc);
    try {
      const line = doc.lineAt(head);
      this.workspaces.add(binding.pane.workspaceId);
      const response = await this.api.inspect({ kind: 'highlights', workspaceId: binding.pane.workspaceId, editorId: this.editorId, path: binding.path, buffers: editorBuffers(binding, siblings), position: { line: line.number - 1, character: head - line.from }, disk: this.disk(binding.pane.workspaceId) });
      if (this.stopped || this.signatureContext !== context || binding.view.state.doc !== doc || siblings.some((item, index) => item.view.state.doc !== docs[index])) return;
      const offset = (point: Target['range']['start']) => { const line = doc.line(Math.min(point.line + 1, doc.lines)); return Math.min(line.from + point.character, line.to); };
      this.uses = { binding, doc, ranges: (response.highlights ?? []).map(range => ({ from: offset(range.start), to: offset(range.end) })) }; this.paint();
    } catch { /* A server that cannot list a symbol's uses leaves the text unmarked. */ }
  }
  private press = (event: PointerEvent) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey) return;
    const surface = surfaceAt(this.hostId, event.target); if (!surface) return;
    const point = diffPoint(surface, event.clientX, event.clientY);
    if (point?.over && wordAt(point.cell.content, point.character)) this.markUses(point); else this.clearDiffUses();
  };
  private clearDiffUses() { const marked = this.diffUses?.ranges.length; this.diffUses = undefined; if (marked) this.paintDiffs(); }
  // Marks the uses of a symbol in the file that a diff shows. The server leaves out lines that differ from the file.
  markUses(point: DiffPoint) {
    const { surface: { root, model, pane: { workspaceId } }, path, line, character } = point;
    const shown = shownLines(model, path), signature = JSON.stringify(shown), current = this.diffUses;
    if (current && current.root === root && current.path === path && current.signature === signature && current.ranges.some(range => covers(range, line, character))) return;
    this.clearDiffUses();
    const uses: DiffUses = { root, workspaceId, path, signature, ranges: [] };
    this.diffUses = uses; this.workspaces.add(workspaceId);
    void (async () => {
      try {
        const response = await this.api.inspect({ kind: 'highlights', workspaceId, editorId: this.editorId, path, buffers: workspaceBuffers(this.hostId, workspaceId), position: { line, character }, disk: this.disk(workspaceId, path), shown });
        if (this.stopped || this.diffUses !== uses) return;
        uses.ranges = response.highlights ?? []; this.paintDiffs();
      } catch { /* As in an editor, the text stays unmarked. */ }
    })();
  }
  private showSignature(signature: Signature, x: number, y: number, binding: Binding, highlighter?: CodeHighlighter) {
    this.showTooltip('', x, y, editorFont(binding));
    this.tooltip.dataset.lspTooltip = 'signature';
    const label = document.createElement('code');
    if (signature.parameter) {
      const [start, end] = signature.parameter;
      const active = document.createElement('strong'); appendCode(active, signature.label.slice(start, end), binding.path, highlighter); active.dataset.activeParameter = ''; active.style.textDecoration = 'underline';
      appendCode(label, signature.label.slice(0, start), binding.path, highlighter); label.append(active); appendCode(label, signature.label.slice(end), binding.path, highlighter);
    } else appendCode(label, signature.label, binding.path, highlighter);
    this.tooltip.append(label);
    if (signature.documentation) { label.style.marginBottom = '6px'; label.style.display = 'block'; this.appendBlocks(signature.documentation, highlighter); }
    if (signature.count > 1) { const overload = document.createElement('div'); overload.textContent = `Overload ${signature.index + 1} of ${signature.count}`; this.tooltip.append(overload); }
    this.positionTooltip(x, y);
  }
  private tick() {
    if (this.stopped || document.hidden) return;
    const bindings = nativeEditors(this.hostId);
    this.completions.update(bindings);
    const focused = bindings.find(binding => binding.view.hasFocus);
    if (focused) {
      const doc = focused.view.state.doc, head = focused.view.state.selection.main.head;
      if (this.signatureContext?.binding.view !== focused.view || this.signatureContext.doc !== doc || this.signatureContext.head !== head) {
        this.hide(); this.signatureContext = { binding: focused, doc, head, changed: Date.now(), requested: false, marked: false };
        // The marks stay while the caret moves within them.
        if (this.uses && (this.uses.binding.view !== focused.view || this.uses.doc !== doc || !this.uses.ranges.some(({ from, to }) => from <= head && head <= to))) { this.uses = undefined; this.paint(); }
      }
      if (!this.signatureContext.marked && Date.now() - this.signatureContext.changed >= 250) void this.findUses(this.signatureContext);
      if (!this.signatureContext.requested && !this.signaturePending && Date.now() - this.signatureContext.changed >= 250) void this.signature(this.signatureContext);
    } else if (this.signatureContext) { this.signatureContext = undefined; this.hide(); }
    const views = new Set(bindings.map(binding => binding.view));
    for (const view of this.records.keys()) if (!views.has(view)) this.records.delete(view);
    for (const binding of bindings) {
      let record = this.records.get(binding.view);
      if (!record) { record = { binding, doc: binding.view.state.doc, changed: Date.now(), checked: 0, pending: false, diagnostics: [] }; this.records.set(binding.view, record); }
      record.binding = binding;
      if (record.doc !== binding.view.state.doc) { record.doc = binding.view.state.doc; record.changed = Date.now(); record.diagnostics = []; this.hide(); this.paint(); }
      if (record.pending || Date.now() - record.changed < 350 || Date.now() - record.checked < 1000 || !binding.element.getClientRects().length) continue;
      void this.check(record);
    }
    this.diffFiles.clear();
    const surfaces = this.tickDiffs(), files = this.tickMarked();
    // Checks start once every workspace's files are known, so each request keeps all of them open.
    for (const record of this.diffRecords.values()) if (record.shown.length && !record.pending && Date.now() - record.checked >= 1000) void this.checkDiff(record, () => this.paintDiffs());
    for (const record of this.markedRecords.values()) if (record.shown.length && !record.pending && Date.now() - record.checked >= 1000) void this.checkDiff(record, () => this.paint());
    for (const workspace of this.workspaces) if (!bindings.some(binding => binding.pane.workspaceId === workspace) && !surfaces.some(surface => surface.pane.workspaceId === workspace) && !files.some(file => file.workspaceId === workspace)) {
      this.workspaces.delete(workspace); void this.api.release({ workspaceId: workspace, editorId: this.editorId }).catch(() => {});
    }
  }
  // Checks the files that visible diffs show, like open editors, and repaints their marks when a diff lays out again.
  private tickDiffs() {
    const surfaces = diffSurfaces(this.hostId).filter(surface => surface.root.getClientRects().length > 0), seen = new Set<string>();
    let repaint = false;
    for (const surface of surfaces) {
      if (this.diffModels.get(surface.root) !== surface.model) repaint = true;
      for (const file of visibleFiles(surface)) {
        const workspaceId = surface.pane.workspaceId, key = `${workspaceId}\n${file.path}`;
        if (seen.has(key)) continue;
        seen.add(key);
        let record = this.diffRecords.get(key);
        if (!record) { record = { workspaceId, path: file.path, shown: [], signature: '', checked: 0, pending: false, diagnostics: [] }; this.diffRecords.set(key, record); }
        if (record.model !== surface.model) {
          record.model = surface.model;
          const shown = shownLines(surface.model, file.path), signature = JSON.stringify(shown);
          if (signature !== record.signature) { record.shown = shown; record.signature = signature; record.diagnostics = []; record.checked = 0; repaint = true; }
        }
        // A deleted file shows no new lines and has nothing to check.
        if (record.shown.length) this.diffFiles.set(workspaceId, [...this.diffFiles.get(workspaceId) ?? [], file.path]);
      }
    }
    for (const key of this.diffRecords.keys()) if (!seen.has(key)) { this.diffRecords.delete(key); repaint = true; }
    if (repaint) this.paintDiffs();
    return surfaces;
  }
  private markedKey(root: HTMLElement, workspaceId: string, path: string) {
    let id = this.rootIds.get(root);
    if (id === undefined) { id = this.nextRoot++; this.rootIds.set(root, id); }
    return `${id}\n${workspaceId}\n${path}`;
  }
  // Checks the files that marked code shows on screen, like the files of a diff. Its squiggles are highlights on the
  // line's own text, so they need no layer.
  private tickMarked() {
    const files = markedFiles(this.hostId), seen = new Set<string>();
    let repaint = false;
    this.markedRoots = new Set(files.map(file => file.root));
    for (const file of files) {
      const { root, workspaceId, path } = file, key = this.markedKey(root, workspaceId, path);
      seen.add(key);
      let record = this.markedRecords.get(key);
      if (!record) { record = { root, workspaceId, path, shown: [], signature: '', checked: 0, pending: false, diagnostics: [] }; this.markedRecords.set(key, record); }
      const shown = shownOf(file.lines), signature = JSON.stringify(shown);
      if (signature !== record.signature) { record.shown = shown; record.signature = signature; if (record.diagnostics.length) repaint = true; record.diagnostics = []; record.checked = 0; }
      if (record.shown.length) this.diffFiles.set(workspaceId, [...this.diffFiles.get(workspaceId) ?? [], path]);
    }
    for (const [key, record] of this.markedRecords) if (!seen.has(key)) { this.markedRecords.delete(key); if (record.diagnostics.length) repaint = true; }
    if (repaint) this.paint();
    return files;
  }
  private async checkDiff(record: DiffRecord, repaint: () => void) {
    const { workspaceId, path, shown, signature } = record;
    record.pending = true; record.checked = Date.now();
    try {
      this.workspaces.add(workspaceId);
      const response = await this.api.inspect({ kind: 'diagnostics', workspaceId, editorId: this.editorId, path, buffers: workspaceBuffers(this.hostId, workspaceId), position: { line: 0, character: 0 }, disk: this.disk(workspaceId, path), shown });
      if (this.stopped || record.signature !== signature) return;
      record.diagnostics = response.diagnostics; record.error = ''; repaint();
    } catch (error) {
      record.diagnostics = []; repaint();
      const message = error instanceof Error ? error.message : String(error), uncovered = /No LSP covers|Missing .paseo\/lsp.json|is not in this workspace's checkout/.test(message);
      if (!this.stopped && message !== record.error && !uncovered) this.notify(message, true);
      record.error = message;
      // A file that no server covers, or that the checkout lacks, is asked about again every 30 seconds, not every second.
      if (uncovered) record.checked = Date.now() + 29_000;
    } finally { record.pending = false; }
  }
  // Squiggles, a symbol's uses and the Ctrl/Cmd link underline sit in a layer over the diff's canvas; the canvas has no text to highlight.
  private paintDiffs() {
    if (this.stopped) return;
    for (const surface of diffSurfaces(this.hostId)) {
      this.diffModels.set(surface.root, surface.model);
      const layer = diffLayer(surface, this.id), marks: HTMLElement[] = [];
      for (const file of surface.model.files) {
        const record = this.diffRecords.get(`${surface.pane.workspaceId}\n${file.path}`), uses = this.diffUses;
        if (uses && uses.root === surface.root && uses.path === file.path && uses.signature === record?.signature) for (const { box } of rangeBoxes(surface, file.path, uses.ranges.map(range => ({ range, value: 0 })))) {
          const mark = document.createElement('div');
          mark.style.cssText = `position:absolute;left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;border-radius:2px;background:color-mix(in srgb,${this.colors.accent} 22%,transparent)`;
          marks.push(mark);
        }
        for (const { box, value } of rangeBoxes(surface, file.path, (record?.diagnostics ?? []).map(item => ({ range: item.range, value: item.severity })))) {
          const mark = document.createElement('div'), color = encodeURIComponent(severityColor(value, this.colors.accent));
          mark.style.cssText = `position:absolute;left:${box.left}px;top:${box.top + box.height - 4}px;width:${box.width}px;height:3px;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='6' height='3'%3E%3Cpath d='M0 2.5L1.5 .5L3 2.5L4.5 .5L6 2.5' fill='none' stroke='${color}'/%3E%3C/svg%3E") repeat-x left bottom`;
          marks.push(mark);
        }
      }
      const link = this.diffLink;
      if (link?.found && link.root === surface.root) for (const { box } of rangeBoxes(surface, link.path, [{ range: { start: { line: link.line, character: link.from }, end: { line: link.line, character: link.to } }, value: 0 }])) {
        const mark = document.createElement('div');
        mark.style.cssText = `position:absolute;left:${box.left}px;top:${box.top + box.height - 3}px;width:${box.width}px;height:0;border-bottom:1px solid ${this.colors.foreground}`;
        marks.push(mark);
      }
      layer.replaceChildren(...marks);
    }
  }
  private async check(record: RecordState) {
    const { binding, doc } = record;
    const siblings = nativeEditors(this.hostId, binding.pane.workspaceId);
    const docs = siblings.map(item => item.view.state.doc);
    record.pending = true; record.checked = Date.now();
    try {
      this.workspaces.add(binding.pane.workspaceId);
      const response = await this.api.inspect({ kind: 'diagnostics', workspaceId: binding.pane.workspaceId, editorId: this.editorId, path: binding.path, buffers: editorBuffers(binding, siblings), position: { line: 0, character: 0 }, disk: this.disk(binding.pane.workspaceId) });
      if (this.stopped || doc !== binding.view.state.doc || siblings.some((item, index) => item.view.state.doc !== docs[index])) return;
      record.diagnostics = response.diagnostics; this.paint(); record.error = '';
    } catch (error) {
      record.diagnostics = []; this.paint();
      const message = error instanceof Error ? error.message : String(error);
      if (!this.stopped && message !== record.error && !/No LSP covers|Missing .paseo\/lsp.json/.test(message)) this.notify(message, true);
      record.error = message;
    } finally { record.pending = false; }
  }
  private paint() {
    if (this.stopped || !CSS.highlights || typeof Highlight === 'undefined') return;
    const highlights = [new Highlight(), new Highlight(), new Highlight(), new Highlight()];
    for (const { binding, doc, diagnostics } of this.records.values()) {
      if (!diagnostics.length || !binding.element.isConnected || binding.view.state.doc !== doc || !binding.element.getClientRects().length) continue;
      const text = doc.toString();
      for (const diagnostic of diagnostics) {
        try {
          const from = positionOffset(text, diagnostic.range.start), to = positionOffset(text, diagnostic.range.end);
          for (const range of visibleRanges(binding.view, from, Math.max(from + 1, to))) highlights[diagnostic.severity - 1].add(range);
        } catch { /* A server range may refer to text that has since changed. */ }
      }
    }
    const uses = new Highlight(), marked = this.uses;
    if (marked?.binding.element.isConnected && marked.binding.view.state.doc === marked.doc) for (const { from, to } of marked.ranges) {
      try { for (const range of visibleRanges(marked.binding.view, from, to)) uses.add(range); } catch { /* The next paint draws it again. */ }
    }
    CSS.highlights.set(`${this.id}-uses`, uses);
    // Marked lines keep their squiggles only while they still show the text that was checked.
    for (const { root, workspaceId, path, shown, diagnostics } of this.markedRecords.values()) {
      if (!diagnostics.length || !root.isConnected) continue;
      const texts = new Map(shown.map(item => [item.line, item.text]));
      for (const line of markedLines(root, this.hostId, workspaceId, path)) {
        if (texts.get(line.line) !== line.text) continue;
        for (const diagnostic of diagnostics) {
          const span = lineSpan(diagnostic.range, line.line, line.text.length), range = span && textRange(line.element, span.from, span.to);
          if (range) highlights[diagnostic.severity - 1].add(range);
        }
      }
    }
    highlights.forEach((highlight, index) => CSS.highlights.set(`${this.id}-${index + 1}`, highlight));
    this.paintLink();
  }
  async dispose() {
    this.clearLink();
    this.stopped = true; clearInterval(this.timer); this.observer.disconnect(); cancelAnimationFrame(this.frame); cancelAnimationFrame(this.diffFrame); this.hide(); this.completions.dispose();
    for (const layer of document.querySelectorAll(`[data-lsp-diff="${this.id}"]`)) layer.remove();
    document.removeEventListener('mousemove', this.mouse, true); document.removeEventListener('pointerdown', this.press, true); document.removeEventListener('keydown', this.key, true); document.removeEventListener('keyup', this.keyUp, true); document.removeEventListener('scroll', this.scroll, true); window.removeEventListener('blur', this.clearLink);
    this.style.remove(); this.tooltip.remove(); for (let i = 1; i <= 4; i++) CSS.highlights?.delete(`${this.id}-${i}`);
    CSS.highlights?.delete(`${this.id}-uses`);
    await Promise.all([...this.workspaces].map(workspaceId => this.api.release({ workspaceId, editorId: this.editorId }).catch(() => {})));
  }
}
function diagnosticText(items: Diagnostic[]) {
  return items.map(item => `${item.severity === 1 ? 'Error' : item.severity === 2 ? 'Warning' : 'Info'}${item.source ? ` (${item.source}${item.code !== undefined ? ` ${item.code}` : ''})` : ''}: ${item.message}`).join('\n\n');
}
function editorFont(binding: Binding) { return getComputedStyle(binding.view.contentDOM).fontFamily || 'monospace'; }
function diffFont(surface: DiffSurface) { return getComputedStyle(surface.root.querySelector('canvas') ?? surface.root).fontFamily || 'monospace'; }
