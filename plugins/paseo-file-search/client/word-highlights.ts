import type { SearchOptions } from "../shared/contract";
import { createMatcher } from "../shared/matcher";
import type { EditorView } from "./editor";

// Marks every occurrence of the searched word in an editor with the CSS Custom Highlight API, so
// nothing is added to Paseo's CodeMirror. Only the lines on screen have DOM to mark, so the marks
// follow the editor each frame while they show, and go away once the selection leaves the
// occurrences, the editor closes or the document changes them away.

const NAME = "file-search-word";
const STYLE_ID = "file-search-word-style";

type Registry = { set(name: string, highlight: unknown): void; delete(name: string): void };
type HighlightClass = new (...ranges: AbstractRange[]) => unknown;

const registry = () => (globalThis as unknown as { CSS?: { highlights?: Registry } }).CSS?.highlights;
const highlightClass = () => (globalThis as unknown as { Highlight?: HighlightClass }).Highlight;

interface Shown {
  view: EditorView;
  options: SearchOptions;
  doc: unknown;
  /** Document positions of the occurrences, in order. */
  occurrences: { from: number; to: number }[];
  ranges: Range[];
  viewport: string;
  frame: number;
}

/** The occurrences of `options` in a document, as `[from, to)` positions. */
export function findOccurrences(view: EditorView, options: SearchOptions): { from: number; to: number }[] {
  const matcher = createMatcher(options);
  const occurrences: { from: number; to: number }[] = [];
  let offset = 0;
  for (const text of view.state.sliceDoc().split("\n")) {
    for (const [from, to] of matcher(text)) occurrences.push({ from: offset + from, to: offset + to });
    offset += text.length + 1;
  }
  return occurrences;
}

export class WordHighlights {
  private shown: Shown | null = null;
  private readonly color: () => string;

  constructor(color: () => string) {
    this.color = color;
  }

  /** Marks the occurrences in `view`, replacing marks shown in any editor before. */
  show(view: EditorView, options: SearchOptions): void {
    this.clear();
    if (!registry() || !highlightClass() || typeof document === "undefined") return;
    this.style();
    this.shown = { view, options, doc: null, occurrences: [], ranges: [], viewport: "", frame: 0 };
    this.tick();
  }

  /** Whether `view` shows the marks. */
  isShownIn(view: EditorView): boolean {
    return this.shown?.view === view;
  }

  clear(): void {
    if (this.shown) cancelAnimationFrame(this.shown.frame);
    this.shown = null;
    registry()?.delete(NAME);
  }

  dispose(): void {
    this.clear();
    if (typeof document !== "undefined") document.getElementById(STYLE_ID)?.remove();
  }

  private style(): void {
    let element = document.getElementById(STYLE_ID);
    if (!element) {
      element = document.createElement("style");
      element.id = STYLE_ID;
      document.head.appendChild(element);
    }
    element.textContent = `::highlight(${NAME}) { background-color: ${this.color()}; }`;
  }

  private tick = (): void => {
    const shown = this.shown;
    if (!shown) return;
    const { view } = shown;
    if (!view.dom.isConnected) return this.clear();
    if (view.state.doc !== shown.doc) {
      shown.doc = view.state.doc;
      shown.occurrences = findOccurrences(view, shown.options);
      shown.viewport = "";
    }
    const { main } = view.state.selection;
    if (!shown.occurrences.some((item) => item.from <= main.from && main.to <= item.to)) return this.clear();
    const viewport = view.visibleRanges.map((range) => `${range.from}-${range.to}`).join(",");
    // CodeMirror redraws lines as they scroll into view or get their syntax colors.
    if (viewport !== shown.viewport || shown.ranges.some((range) => !range.startContainer.isConnected)) {
      shown.viewport = viewport;
      this.paint(shown);
    }
    shown.frame = requestAnimationFrame(this.tick);
  };

  private paint(shown: Shown): void {
    const ranges: Range[] = [];
    for (const visible of shown.view.visibleRanges) {
      for (const occurrence of shown.occurrences) {
        if (occurrence.to < visible.from || occurrence.from > visible.to) continue;
        try {
          const start = shown.view.domAtPos(occurrence.from);
          const end = shown.view.domAtPos(occurrence.to);
          const range = document.createRange();
          range.setStart(start.node, start.offset);
          range.setEnd(end.node, end.offset);
          ranges.push(range);
        } catch {
          // A position CodeMirror has not drawn; the next frame tries again.
        }
      }
    }
    shown.ranges = ranges;
    const Highlight = highlightClass();
    if (Highlight) registry()?.set(NAME, new Highlight(...ranges));
  }
}
