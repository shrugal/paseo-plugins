import type { IntelligenceColors } from './intelligence.ts';
import type { Target } from '../shared/contracts.ts';
import { renameDialog } from './rename.ts';
import { symbolKind } from './outline.ts';
import type { PickerItem } from './symbol-match.ts';

export type PickerOptions = {
  title: string;
  // Answers each query; an answer that a newer query replaced is ignored.
  search(query: string): Promise<{ items: PickerItem[]; note?: string }>;
  // Wait this long after the last key before searching.
  debounce?: number;
};

const LIMIT = 1000;
// A search field over a list of symbols, in the rename dialog's style. Arrow keys move through the list, Enter opens
// the symbol and Escape closes the dialog.
export function symbolPicker(options: PickerOptions, colors?: IntelligenceColors): { result: Promise<Target | null>; cancel(): void } {
  const dialog = renameDialog(colors); dialog.setAttribute('aria-label', options.title);
  dialog.style.width = '640px';
  const style = document.createElement('style');
  style.textContent = `
    dialog[data-lsp-rename] [role=listbox] { list-style:none; margin:12px 0 0; padding:0; max-height:min(55vh,440px); overflow:auto; }
    dialog[data-lsp-rename] [role=option] { display:flex; align-items:baseline; gap:8px; padding:4px 8px; border-radius:6px; cursor:pointer; white-space:nowrap; }
    dialog[data-lsp-rename] [role=option][aria-selected=true] { background:color-mix(in srgb,var(--accent) 20%,transparent); }
    dialog[data-lsp-rename] [role=option] > * { min-width:0; overflow:hidden; text-overflow:ellipsis; }
    dialog[data-lsp-rename] [data-kind] { flex:none; width:80px; font-size:12px; opacity:.65; }
    dialog[data-lsp-rename] [data-name] { flex:0 1 auto; min-width:4em; font-family:ui-monospace,monospace; }
    dialog[data-lsp-rename] [data-muted] { flex:0 100 auto; font-size:12px; opacity:.65; }
    dialog[data-lsp-rename] [data-where] { flex:0 1 auto; min-width:6em; margin-left:auto; direction:rtl; text-align:left; }
    dialog[data-lsp-rename] mark { background:none; color:var(--accent); font-weight:700; }
    dialog[data-lsp-rename] [data-status] { margin-top:8px; font-size:12px; opacity:.75; white-space:pre-line; }
  `;
  const title = document.createElement('h2'); title.textContent = options.title; title.style.marginBottom = '12px';
  const input = document.createElement('input'); input.type = 'search'; input.placeholder = 'Symbol name'; input.spellcheck = false; input.autocomplete = 'off';
  input.setAttribute('role', 'combobox'); input.setAttribute('aria-label', options.title); input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-expanded', 'true');
  const list = document.createElement('ul'); list.setAttribute('role', 'listbox'); list.id = `lsp-symbols-${Math.random().toString(36).slice(2)}`; list.setAttribute('aria-label', 'Symbols');
  input.setAttribute('aria-controls', list.id);
  const status = document.createElement('div'); status.dataset.status = ''; status.setAttribute('aria-live', 'polite');
  dialog.append(style, title, input, status, list); document.body.append(dialog);

  let items: PickerItem[] = [], active = 0, request = 0, timer: ReturnType<typeof setTimeout> | undefined, finished = false;
  let finish!: (value: Target | null) => void;
  const result = new Promise<Target | null>(resolve => {
    finish = value => { if (finished) return; finished = true; clearTimeout(timer); dialog.close(); dialog.remove(); resolve(value); };
  });
  const select = (index: number) => {
    if (!items.length) return;
    active = Math.max(0, Math.min(items.length - 1, index));
    for (const [at, option] of [...list.children].entries()) option.setAttribute('aria-selected', String(at === active));
    const option = list.children[active] as HTMLElement | undefined;
    if (option) { input.setAttribute('aria-activedescendant', option.id); option.scrollIntoView({ block: 'nearest' }); }
  };
  const marked = (text: string, marks: number[]) => {
    const element = document.createElement('span'); element.dataset.name = '';
    const set = new Set(marks);
    for (let index = 0; index < text.length; index++) {
      if (set.has(index)) { const mark = document.createElement('mark'); mark.textContent = text[index]; element.append(mark); }
      else element.append(text[index]);
    }
    return element;
  };
  const render = (next: PickerItem[], note?: string) => {
    items = next.slice(0, LIMIT); list.replaceChildren(); input.removeAttribute('aria-activedescendant');
    for (const [index, item] of items.entries()) {
      const option = document.createElement('li'); option.id = `${list.id}-${index}`; option.setAttribute('role', 'option');
      option.style.paddingLeft = `${8 + item.depth * 14}px`;
      const kind = document.createElement('span'); kind.dataset.kind = ''; kind.textContent = symbolKind(item.kind).label;
      option.append(kind, marked(item.name, item.marks));
      const detail = [item.container, item.detail].filter(Boolean).join(' · ');
      if (detail) { const muted = document.createElement('span'); muted.dataset.muted = ''; muted.textContent = detail; option.append(muted); }
      const where = document.createElement('span'); where.dataset.muted = ''; where.dataset.where = '';
      // Right-to-left keeps the end of a long path visible; the marks keep its slashes in order.
      where.textContent = `\u200e${item.path ? `${item.path}:` : 'line '}${item.target.range.start.line + 1}\u200e`;
      option.append(where);
      option.addEventListener('mousemove', () => { if (active !== index) select(index); });
      option.addEventListener('click', () => finish(item.target));
      list.append(option);
    }
    status.textContent = [note, next.length > LIMIT ? `Showing the first ${LIMIT} of ${next.length}. Type to narrow the list.` : '', next.length || note ? '' : 'No symbols match.'].filter(Boolean).join('\n');
    select(0);
  };
  const search = () => {
    const query = input.value, current = ++request;
    if (!items.length) status.textContent = 'Searching…';
    options.search(query).then(
      answer => { if (!finished && current === request) render(answer.items, answer.note); },
      error => { if (!finished && current === request) render([], error instanceof Error ? error.message : String(error)); },
    );
  };
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, options.debounce ?? 0); });
  input.addEventListener('keydown', (event: KeyboardEvent) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : event.key === 'PageDown' ? 10 : event.key === 'PageUp' ? -10 : 0;
    if (step) { event.preventDefault(); select(active + step); return; }
    if (event.key === 'Enter') { event.preventDefault(); if (items[active]) finish(items[active].target); }
  });
  dialog.addEventListener('cancel', (event: Event) => { event.preventDefault(); finish(null); });
  dialog.showModal(); input.focus(); search();
  return { result, cancel: () => finish(null) };
}
