import type { EditorView } from '@codemirror/view';
import type { PluginTheme } from '@getpaseo/plugin';
import { appendCode, editorHighlighter, type CodeHighlighter } from './tooltip-code.ts';
import { appendMarkdown } from './markdown.ts';
import { Completions } from './completion.ts';
import { nativeEditors, editorBuffers, type Binding } from './native.ts';
import { positionOffset, type Diagnostic, type EditorApi, type Signature, type TooltipBlock } from '../shared/contracts.ts';

export type IntelligenceColors = Pick<PluginTheme['colors'], 'border' | 'surface0' | 'foreground' | 'accent'>;
type Link = { binding: Binding; doc: EditorView['state']['doc']; from: number; to: number; found: boolean };
type RecordState = { binding: Binding; doc: EditorView['state']['doc']; changed: number; checked: number; pending: boolean; error?: string; diagnostics: Diagnostic[] };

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
  private signatureContext?: { binding: Binding; doc: EditorView['state']['doc']; head: number; changed: number; requested: boolean };
  private signaturePending = false;
  private workspaces = new Set<string>();
  private pointer?: { x: number; y: number; target: EventTarget | null };
  private link?: Link;
  private timer: ReturnType<typeof setInterval>;
  private observer: MutationObserver;
  constructor(private api: EditorApi, private hostId: string, private editorId: string, colors: IntelligenceColors, private notify: (message: string, error?: boolean) => void) {
    this.completions = new Completions(hostId, editorId, () => this.api, workspace => this.workspaces.add(workspace), (message, error) => this.notify(message, error));
    document.head.append(this.style);
    this.tooltip.id = this.id; this.tooltip.dataset.lspTooltip = ''; this.tooltip.setAttribute('role', 'tooltip');
    document.body.append(this.tooltip); this.update(api, colors, notify); this.hide();
    document.addEventListener('mousemove', this.mouse, true);
    document.addEventListener('keydown', this.key, true);
    document.addEventListener('keyup', this.keyUp, true);
    document.addEventListener('scroll', this.scroll, true);
    window.addEventListener('blur', this.clearLink);
    this.observer = new MutationObserver(() => { if (!this.frame) this.frame = requestAnimationFrame(() => { this.frame = 0; this.paint(); }); });
    this.observer.observe(document.body, { childList: true, subtree: true });
    this.timer = setInterval(() => this.tick(), 250); this.tick();
  }
  update(api: EditorApi, colors: IntelligenceColors, notify: (message: string, error?: boolean) => void) {
    this.api = api; this.notify = notify;
    this.style.textContent = `::highlight(${this.id}-link) { text-decoration: underline; text-underline-offset: 3px; }
[data-testid="file-source-editor"][data-lsp-link] .cm-content { cursor: pointer; }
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
    return this.api.symbols({ workspaceId: binding.pane.workspaceId, editorId: this.editorId, path: binding.path, buffers: editorBuffers(binding) });
  }
  workspaceSymbols(workspaceId: string, query: string) {
    const bindings = nativeEditors(this.hostId, workspaceId);
    if (bindings.length) this.workspaces.add(workspaceId);
    return this.api.workspaceSymbols({ workspaceId, editorId: this.editorId, query, buffers: bindings.length ? editorBuffers(bindings[0], bindings) : [] });
  }
  // The servers that workspace searches use and that are still loading, until the returned function stops it.
  watchLoading(workspaceId: string, onChange: (loading: string[]) => void) {
    return this.api.watchLoading?.({ workspaceId, editorId: this.editorId }, onChange) ?? (() => {});
  }
  private hide() { this.hoverRequest++; clearTimeout(this.hoverTimer); this.tooltip.style.display = 'none'; }
  private key = (event: KeyboardEvent) => {
    this.hide();
    if (event.key === 'Control' || event.key === 'Meta') this.updateLink(); else this.clearLink();
    if (event.ctrlKey && event.shiftKey && event.code === 'Space' && !event.altKey && !event.metaKey) {
      const binding = nativeEditors(this.hostId).find(item => item.element.contains(event.target as Node));
      if (binding) {
        event.preventDefault(); event.stopImmediatePropagation();
        this.signatureContext = { binding, doc: binding.view.state.doc, head: binding.view.state.selection.main.head, changed: 0, requested: false };
      }
    }
  };
  private keyUp = (event: KeyboardEvent) => { if (event.key === 'Control' || event.key === 'Meta') this.clearLink(); };
  // Ctrl/Cmd+hover underlines the word under the pointer once a definition resolves, like a link that Ctrl/Cmd+click follows.
  private updateLink() {
    const pointer = this.pointer;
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
      const response = await this.api.lookup({ kind: 'definition', workspaceId: binding.pane.workspaceId, editorId: this.editorId, path: binding.path, buffers: editorBuffers(binding, siblings), position: { line: line.number - 1, character: from - line.from } });
      if (this.stopped || this.link !== link || binding.view.state.doc !== doc || siblings.some((item, index) => item.view.state.doc !== docs[index]) || !response.targets.length) return;
      link.found = true; binding.element.dataset.lspLink = ''; this.paintLink();
    } catch { /* A symbol without a definition simply stays plain. */ }
  }
  private clearLink = () => {
    if (!this.link) return;
    delete this.link.binding.element.dataset.lspLink; this.link = undefined; CSS.highlights?.delete(`${this.id}-link`);
  };
  private paintLink() {
    if (this.stopped || !CSS.highlights || typeof Highlight === 'undefined') return;
    const link = this.link;
    if (link && (!link.binding.element.isConnected || link.binding.view.state.doc !== link.doc)) { this.clearLink(); return; }
    if (!link?.found) { CSS.highlights.delete(`${this.id}-link`); return; }
    try {
      const a = link.binding.view.domAtPos(link.from), b = link.binding.view.domAtPos(link.to);
      const range = document.createRange(); range.setStart(a.node, a.offset); range.setEnd(b.node, b.offset);
      CSS.highlights.set(`${this.id}-link`, new Highlight(range));
    } catch { CSS.highlights.delete(`${this.id}-link`); }
  }
  private scroll = (event: Event) => {
    if (event.target !== document && ![...this.records.values()].some(({ binding }) => event.target instanceof Node && (binding.element.contains(event.target) || event.target.contains(binding.element)))) return;
    this.hide(); this.clearLink(); this.paint();
  };
  private mouse = (event: MouseEvent) => {
    if (this.tooltip.contains(event.target as Node)) return;
    this.hide();
    this.pointer = { x: event.clientX, y: event.clientY, target: event.target };
    if (event.ctrlKey || event.metaKey) { this.updateLink(); return; }
    this.clearLink();
    const binding = nativeEditors(this.hostId).find(item => item.element.contains(event.target as Node));
    const record = binding && this.records.get(binding.view);
    if (!binding || !record || record.doc !== binding.view.state.doc) return;
    const offset = binding.view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (offset === null) return;
    const items = record.diagnostics.filter(item => { try { return positionOffset(record.doc.toString(), item.range.start) <= offset && positionOffset(record.doc.toString(), item.range.end) >= offset; } catch { return false; } });
    const request = this.hoverRequest;
    const doc = binding.view.state.doc;
    this.hoverTimer = setTimeout(() => {
      if (items.length) this.showTooltip(items.map(item => `${item.severity === 1 ? 'Error' : item.severity === 2 ? 'Warning' : 'Info'}${item.source ? ` (${item.source}${item.code !== undefined ? ` ${item.code}` : ''})` : ''}: ${item.message}`).join('\n\n'), event.clientX, event.clientY, binding);
      else void this.hover(binding, offset, doc, request, event.clientX, event.clientY);
    }, 250);
  };
  private showTooltip(text: string, x: number, y: number, binding: Binding) {
    this.tooltip.style.fontFamily = getComputedStyle(binding.view.contentDOM).fontFamily || 'monospace';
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
      const response = await this.api.inspect({ kind: 'hover', workspaceId: binding.pane.workspaceId, editorId: this.editorId, path: binding.path, buffers: editorBuffers(binding, siblings), position: { line: line.number - 1, character: offset - line.from } });
      const highlighter = response.hover ? await editorHighlighter(() => binding.view.state) : undefined;
      if (this.stopped || request !== this.hoverRequest || binding.view.state.doc !== doc || siblings.some((item, index) => item.view.state.doc !== docs[index])) return;
      if (response.hover) {
        this.showTooltip('', x, y, binding);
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
      const response = await this.api.inspect({ kind: 'signature', workspaceId: binding.pane.workspaceId, editorId: this.editorId, path: binding.path, buffers: editorBuffers(binding, siblings), position: { line: line.number - 1, character: head - line.from } });
      const highlighter = response.signature ? await editorHighlighter(() => binding.view.state) : undefined;
      if (this.stopped || request !== this.hoverRequest || !binding.view.hasFocus || doc !== binding.view.state.doc || head !== binding.view.state.selection.main.head || siblings.some((item, index) => item.view.state.doc !== docs[index])) return;
      const coords = binding.view.coordsAtPos(head);
      if (response.signature && coords) this.showSignature(response.signature, coords.left, coords.bottom, binding, highlighter);
    } catch { /* Unsupported or unavailable signature help must not interrupt typing. */ }
    finally { this.signaturePending = false; }
  }
  private showSignature(signature: Signature, x: number, y: number, binding: Binding, highlighter?: CodeHighlighter) {
    this.showTooltip('', x, y, binding);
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
        this.hide(); this.signatureContext = { binding: focused, doc, head, changed: Date.now(), requested: false };
      }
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
    for (const workspace of this.workspaces) if (!bindings.some(binding => binding.pane.workspaceId === workspace)) {
      this.workspaces.delete(workspace); void this.api.release({ workspaceId: workspace, editorId: this.editorId }).catch(() => {});
    }
  }
  private async check(record: RecordState) {
    const { binding, doc } = record;
    const siblings = nativeEditors(this.hostId, binding.pane.workspaceId);
    const docs = siblings.map(item => item.view.state.doc);
    record.pending = true; record.checked = Date.now();
    try {
      this.workspaces.add(binding.pane.workspaceId);
      const response = await this.api.inspect({ kind: 'diagnostics', workspaceId: binding.pane.workspaceId, editorId: this.editorId, path: binding.path, buffers: editorBuffers(binding, siblings), position: { line: 0, character: 0 } });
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
          for (const visible of binding.view.visibleRanges) {
            const start = Math.max(from, visible.from), end = Math.min(Math.max(from + 1, to), visible.to);
            if (start >= end) continue;
            const a = binding.view.domAtPos(start), b = binding.view.domAtPos(end);
            const range = document.createRange(); range.setStart(a.node, a.offset); range.setEnd(b.node, b.offset);
            highlights[diagnostic.severity - 1].add(range);
          }
        } catch { /* A server range may refer to text that has since changed. */ }
      }
    }
    highlights.forEach((highlight, index) => CSS.highlights.set(`${this.id}-${index + 1}`, highlight));
    this.paintLink();
  }
  async dispose() {
    this.stopped = true; clearInterval(this.timer); this.observer.disconnect(); cancelAnimationFrame(this.frame); this.hide(); this.completions.dispose();
    this.clearLink();
    document.removeEventListener('mousemove', this.mouse, true); document.removeEventListener('keydown', this.key, true); document.removeEventListener('keyup', this.keyUp, true); document.removeEventListener('scroll', this.scroll, true); window.removeEventListener('blur', this.clearLink);
    this.style.remove(); this.tooltip.remove(); for (let i = 1; i <= 4; i++) CSS.highlights?.delete(`${this.id}-${i}`);
    await Promise.all([...this.workspaces].map(workspaceId => this.api.release({ workspaceId, editorId: this.editorId }).catch(() => {})));
  }
}
