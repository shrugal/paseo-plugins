import type { IntelligenceColors } from './intelligence.ts';
import type { KindFilter } from './kind-filter.ts';
import { renameDialog } from './rename.ts';
import { onlyKind, outlineKinds, symbolKind, toggleKind } from './outline.ts';
import type { PickerItem, SymbolTarget } from './symbol-match.ts';

export type PickerOptions = {
  title: string;
  // Answers each query; an answer that a newer query replaced is ignored.
  search(query: string): Promise<{ items: PickerItem[]; note?: string }>;
  // Wait this long after the last key before searching.
  debounce?: number;
  // Reports the language servers that are still loading until the returned function stops it. The dialog shows a
  // spinner while any load and searches again each time one finishes.
  watch?(onChange: (loading: string[]) => void): () => void;
  // A choice to make before the search can start; the dialog shows it first and turns into the search after it.
  setup?: PickerSetup;
};
export type PickerSetup = {
  intro: string;
  // The choices, all ticked at first. Without any, the note explains why.
  servers: { name: string; detail: string }[];
  note?: string;
  // Saves the ticked choices; a rejection shows its message and keeps the choice open.
  create(names: string[]): Promise<void>;
};

const LIMIT = 1000;
// A search field over a list of symbols, in the rename dialog's style. Arrow keys move through the list, Enter opens
// the symbol and Escape closes the dialog. The kind chips use the filter the outline shows too.
export function symbolPicker(options: PickerOptions, filter: KindFilter, colors?: IntelligenceColors): { result: Promise<SymbolTarget | null>; cancel(): void } {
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
    dialog[data-lsp-rename] [data-kinds] { display:flex; flex-wrap:wrap; gap:4px; margin-top:8px; }
    dialog[data-lsp-rename] [data-kinds]:empty { display:none; }
    dialog[data-lsp-rename] [data-kinds] button { padding:1px 8px; border-radius:11px; font-size:12px; line-height:18px; background:color-mix(in srgb,var(--foreground) 8%,transparent); }
    dialog[data-lsp-rename] [data-kinds] button[aria-pressed=false] { border-color:transparent; background:none; opacity:.55; text-decoration:line-through; }
    dialog[data-lsp-rename] [data-kinds] button span { margin-left:5px; opacity:.65; }
    dialog[data-lsp-rename] [data-kinds] button[data-all] { border-color:transparent; background:none; color:var(--accent); }
    dialog[data-lsp-rename] [data-loading] { position:absolute; top:28px; right:24px; width:14px; height:14px; box-sizing:border-box; border:2px solid color-mix(in srgb,var(--foreground) 20%,transparent); border-top-color:var(--accent); border-radius:50%; animation:lsp-spin .8s linear infinite; }
    dialog[data-lsp-rename] [data-loading][hidden] { display:none; }
    @keyframes lsp-spin { to { transform:rotate(1turn); } }
    @media (prefers-reduced-motion: reduce) { dialog[data-lsp-rename] [data-loading] { animation-duration:3s; } }
    dialog[data-lsp-rename] [data-setup] p { margin:0 0 12px; opacity:.8; }
    dialog[data-lsp-rename] [data-setup] fieldset { margin:0; padding:0; border:none; max-height:min(45vh,360px); overflow:auto; }
    dialog[data-lsp-rename] [data-setup] label { display:flex; align-items:center; gap:8px; padding:4px 0; cursor:pointer; white-space:nowrap; }
    dialog[data-lsp-rename] [data-setup] label > span { min-width:0; overflow:hidden; text-overflow:ellipsis; }
    dialog[data-lsp-rename] [data-setup] input[type=checkbox] { display:inline-block; flex:none; width:auto; margin:0; padding:0; accent-color:var(--accent); }
    dialog[data-lsp-rename] [data-setup] button:disabled { opacity:.5; cursor:default; }
  `;
  const title = document.createElement('h2'); title.textContent = options.title; title.style.marginBottom = '12px';
  const input = document.createElement('input'); input.type = 'search'; input.placeholder = 'Symbol name'; input.spellcheck = false; input.autocomplete = 'off';
  input.setAttribute('role', 'combobox'); input.setAttribute('aria-label', options.title); input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-expanded', 'true');
  const list = document.createElement('ul'); list.setAttribute('role', 'listbox'); list.id = `lsp-symbols-${Math.random().toString(36).slice(2)}`; list.setAttribute('aria-label', 'Symbols');
  input.setAttribute('aria-controls', list.id);
  const status = document.createElement('div'); status.dataset.status = ''; status.setAttribute('aria-live', 'polite');
  const kinds = document.createElement('div'); kinds.dataset.kinds = ''; kinds.setAttribute('role', 'group'); kinds.setAttribute('aria-label', 'Filter by kind');
  const spinner = document.createElement('div'); spinner.dataset.loading = ''; spinner.setAttribute('role', 'status'); spinner.hidden = true;
  const searching = [input, kinds, status, list];
  dialog.append(style, title, spinner, ...(options.setup ? [] : searching)); document.body.append(dialog);

  let answer: { items: PickerItem[]; note?: string } | undefined, items: PickerItem[] = [], active = 0, request = 0, finished = false;
  let timer: ReturnType<typeof setTimeout> | undefined, hold: ReturnType<typeof setTimeout> | undefined, held = false;
  let finish!: (value: SymbolTarget | null) => void, unwatch = () => {};
  const result = new Promise<SymbolTarget | null>(resolve => {
    finish = value => { if (finished) return; finished = true; clearTimeout(timer); clearTimeout(hold); stop(); unwatch(); dialog.close(); dialog.remove(); resolve(value); };
  });
  // The filter can change while the dialog is open, when the stored one loads.
  const stop = filter.subscribe(() => { if (answer) render(); });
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
  // A chip for each kind among the matches, before the filter. Pressing one keeps the focus in the field.
  const chip = (kind: number, count: number) => {
    const { label } = symbolKind(kind), shown = !filter.get().includes(kind);
    const button = document.createElement('button'); button.type = 'button'; button.dataset.chip = String(kind);
    button.setAttribute('aria-pressed', String(shown)); button.title = `${shown ? 'Hide' : 'Show'} ${label} symbols; hold to show only these`;
    const number = document.createElement('span'); number.textContent = String(count);
    button.append(label, number);
    button.addEventListener('mousedown', event => event.preventDefault());
    // A hold shows only this kind, and the mouse click that ends it does nothing. Enter and Space always toggle.
    button.addEventListener('pointerdown', () => { held = false; clearTimeout(hold); hold = setTimeout(() => { held = true; filter.set(onlyKind(kind)); }, 500); });
    for (const type of ['pointerup', 'pointerleave', 'pointercancel']) button.addEventListener(type, () => clearTimeout(hold));
    button.addEventListener('click', event => { if (held && event.detail) held = false; else filter.set(toggleKind(filter.get(), kind)); });
    return button;
  };
  const showAll = document.createElement('button'); showAll.type = 'button'; showAll.dataset.all = ''; showAll.textContent = 'Show all';
  showAll.addEventListener('mousedown', event => event.preventDefault());
  showAll.addEventListener('click', () => { filter.set([]); input.focus(); });
  const render = () => {
    const hidden = filter.get(), all = answer?.items ?? [], next = all.filter(item => !hidden.includes(item.kind)), note = answer?.note;
    // Chips are rebuilt, so a chip that had the keyboard focus gets it back.
    const focused = kinds.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.chip : undefined;
    const counts = outlineKinds(all);
    kinds.replaceChildren(...counts.map(({ kind, count }) => chip(kind, count)), ...counts.some(({ kind }) => hidden.includes(kind)) ? [showAll] : []);
    if (focused) kinds.querySelector<HTMLElement>(`[data-chip="${focused}"]`)?.focus();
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
    const empty = next.length ? '' : all.length ? 'No symbols of the shown kinds match.' : note ? '' : 'No symbols match.';
    status.textContent = [note, next.length > LIMIT ? `Showing the first ${LIMIT} of ${next.length}. Type to narrow the list.` : '', empty].filter(Boolean).join('\n');
    select(0);
  };
  const search = () => {
    const query = input.value, current = ++request;
    if (!answer?.items.length) status.textContent = 'Searching…';
    options.search(query).then(
      next => { if (!finished && current === request) { answer = next; render(); } },
      error => { if (!finished && current === request) { answer = { items: [], note: error instanceof Error ? error.message : String(error) }; render(); } },
    );
  };
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, options.debounce ?? 0); });
  let loading: string[] = [];
  const start = () => {
    unwatch = options.watch?.(next => {
      if (finished) return;
      const done = loading.some(name => !next.includes(name));
      loading = next; spinner.hidden = !next.length;
      const names = next.join(', ');
      spinner.title = `Loading ${names}`; spinner.setAttribute('aria-label', next.length ? `Language servers loading: ${names}` : '');
      if (done) { clearTimeout(timer); search(); }
    }) ?? (() => {});
    input.focus(); search();
  };
  // The setup is a form, so Enter in it presses Add; the search replaces it once Add has saved the choice.
  const setup = (choice: PickerSetup) => {
    const form = document.createElement('form'); form.dataset.setup = '';
    const intro = document.createElement('p'); intro.textContent = choice.intro;
    const fieldset = document.createElement('fieldset'); fieldset.setAttribute('aria-label', 'Servers');
    const boxes = choice.servers.map(({ name, detail }) => {
      const label = document.createElement('label'), box = document.createElement('input');
      box.type = 'checkbox'; box.checked = true; box.value = name;
      const caption = document.createElement('span'); caption.dataset.name = ''; caption.textContent = name;
      const muted = document.createElement('span'); muted.dataset.muted = ''; muted.textContent = detail;
      label.append(box, caption, muted); fieldset.append(label);
      return box;
    });
    const message = document.createElement('div'); message.dataset.status = ''; message.setAttribute('aria-live', 'polite');
    message.textContent = choice.servers.length ? '' : choice.note ?? 'There are no default servers to choose from.';
    const footer = document.createElement('footer');
    const add = document.createElement('button'); add.type = 'submit'; add.dataset.primary = ''; add.textContent = 'Add';
    const update = () => { add.disabled = !boxes.some(box => box.checked); };
    fieldset.addEventListener('change', update); update();
    footer.append(add);
    form.append(intro, ...(choice.servers.length ? [fieldset] : []), message, ...(choice.servers.length ? [footer] : []));
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (add.disabled) return;
      add.disabled = true; message.textContent = 'Adding…';
      choice.create(boxes.filter(box => box.checked).map(box => box.value)).then(
        () => { if (!finished) { form.replaceWith(...searching); start(); } },
        error => { if (!finished) { message.textContent = error instanceof Error ? error.message : String(error); update(); } },
      );
    });
    dialog.append(form);
    return boxes[0];
  };
  input.addEventListener('keydown', (event: KeyboardEvent) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : event.key === 'PageDown' ? 10 : event.key === 'PageUp' ? -10 : 0;
    if (step) { event.preventDefault(); select(active + step); return; }
    if (event.key === 'Enter') { event.preventDefault(); if (items[active]) finish(items[active].target); }
  });
  dialog.addEventListener('cancel', (event: Event) => { event.preventDefault(); finish(null); });
  const first = options.setup && setup(options.setup);
  dialog.showModal();
  if (!options.setup) start(); else first?.focus();
  return { result, cancel: () => finish(null) };
}
