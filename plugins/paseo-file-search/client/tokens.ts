import type { FileMatches, LineRequest, LineTokens } from "../shared/contract";

/** The highlight RPC's limit on lines per request. */
const LINES_PER_REQUEST = 500;

export type FetchTokens = (
  path: string,
  lines: LineRequest[],
) => Promise<{ palette: string[]; lines: (LineTokens | null)[] }>;

export interface FileTokens {
  palette: string[];
  /** Color runs from each result row's first character; null when the row stays plain. */
  lines: ReadonlyMap<number, LineTokens["tokens"] | null>;
}

/**
 * Syntax colors for one search's results, asked for per file as its rows render. A file that
 * changed since the search no longer fits its rows, and those rows stay plain.
 */
export class TokenStore {
  private readonly files = new Map<string, FileTokens>();
  private readonly requested = new Map<string, Set<number>>();
  private readonly listeners = new Set<() => void>();
  private readonly fetchTokens: FetchTokens;

  constructor(fetchTokens: FetchTokens) {
    this.fetchTokens = fetchTokens;
  }

  /** Asks for the rows of `file` not asked for yet. */
  ensure(file: FileMatches): void {
    let seen = this.requested.get(file.path);
    if (!seen) this.requested.set(file.path, (seen = new Set()));
    const missing = file.matches.filter((match) => !seen.has(match.line));
    for (const match of missing) seen.add(match.line);
    for (let start = 0; start < missing.length; start += LINES_PER_REQUEST) {
      const rows = missing.slice(start, start + LINES_PER_REQUEST);
      const lines = rows.map((match) => ({
        line: match.line,
        from: match.offset,
        to: match.offset + match.text.length,
      }));
      this.fetchTokens(file.path, lines).then(
        (result) => this.store(file.path, rows, result),
        () => undefined,
      );
    }
  }

  private store(
    path: string,
    rows: FileMatches["matches"],
    result: { palette: string[]; lines: (LineTokens | null)[] },
  ): void {
    const current = this.files.get(path);
    const palette = [...(current?.palette ?? [])];
    // Each response numbers its own palette; renumber into the file's.
    const renumber = result.palette.map((color) => {
      const index = palette.indexOf(color);
      return index === -1 ? palette.push(color) - 1 : index;
    });
    const lines = new Map(current?.lines);
    rows.forEach((match, index) => {
      const tokens = result.lines[index];
      lines.set(
        match.line,
        tokens && tokens.length === match.length
          ? tokens.tokens.map(([length, color]): [number, number] => [
              length,
              color === -1 ? -1 : renumber[color]!,
            ])
          : null,
      );
    });
    this.files.set(path, { palette, lines });
    for (const listener of this.listeners) listener();
  }

  get(path: string): FileTokens | undefined {
    return this.files.get(path);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}
