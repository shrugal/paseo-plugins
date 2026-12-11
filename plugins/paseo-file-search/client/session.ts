import type { FileMatches, LineRequest, LineTokens, SearchEvent, SearchOptions } from "../shared/contract";
import { syntaxTheme } from "./colors";
import { targetsOf, type Target } from "./navigate";
import { appendFiles } from "./results";
import { TokenStore } from "./tokens";

export type Results =
  | { status: "searching"; files: FileMatches[] }
  | { status: "done"; files: FileMatches[]; truncated: boolean; ms: number }
  | { status: "error"; files: FileMatches[]; message: string };

export interface SessionState {
  /** Counts searches, so a view can tell a new one from more results of the same. */
  id: number;
  options: SearchOptions | null;
  results: Results | null;
  linkError: string | null;
  /** The occurrence last opened from the results, as an index of `targets()`. */
  current: number | null;
}

export interface SessionDeps {
  workspaceId: string;
  /** Starts the search subscription; the returned function releases it. */
  subscribe(
    input: SearchOptions & { workspaceId: string; run: number },
    onEvent: (event: SearchEvent) => void,
    onFailed: (error: Error) => void,
  ): () => void;
  fetchTokens(
    path: string,
    lines: LineRequest[],
    theme: string,
    scheme: "light" | "dark",
  ): Promise<{ palette: string[]; lines: (LineTokens | null)[] }>;
  scheme(): "light" | "dark";
}

export const sameOptions = (a: SearchOptions, b: SearchOptions) =>
  (Object.keys(a) as (keyof SearchOptions)[]).every((key) => a[key] === b[key]);

const idle = (id: number): SessionState => ({
  id,
  options: null,
  results: null,
  linkError: null,
  current: null,
});

/** One workspace's search and its results, kept outside the Search tab so they outlive it. */
export class SearchSession {
  private state: SessionState = idle(0);
  private readonly listeners = new Set<() => void>();
  private release: (() => void) | null = null;
  private cache: { files: FileMatches[]; targets: Target[] } | null = null;
  private tokenStore: TokenStore | null = null;
  private readonly deps: SessionDeps;

  constructor(deps: SessionDeps) {
    this.deps = deps;
  }

  getState = (): SessionState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(patch: Partial<SessionState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** Runs `options` unless they already run; `force` runs them again. */
  search(options: SearchOptions, { force = false } = {}): void {
    if (!force && this.state.options && sameOptions(this.state.options, options)) return;
    this.release?.();
    this.tokenStore = null;
    const id = this.state.id + 1;
    this.set({
      id,
      options,
      results: { status: "searching", files: [] },
      linkError: null,
      current: null,
    });
    this.release = this.deps.subscribe(
      { ...options, workspaceId: this.deps.workspaceId, run: id },
      (event) => {
        if (this.state.id === id) this.onEvent(event);
      },
      (error) => {
        if (this.state.id === id) this.set({ linkError: error.message });
      },
    );
  }

  clear(): void {
    this.release?.();
    this.release = null;
    this.tokenStore = null;
    this.state = idle(this.state.id + 1);
    for (const listener of this.listeners) listener();
  }

  private onEvent(event: SearchEvent): void {
    const files = this.state.results?.files ?? [];
    switch (event.type) {
      // A reconnect runs the search again from the start.
      case "start":
        this.tokenStore = null;
        this.set({ results: { status: "searching", files: [] }, current: null });
        break;
      case "files":
        this.set({ results: { status: "searching", files: appendFiles(files, event.files) } });
        break;
      case "done":
        this.set({ results: { status: "done", files, truncated: event.truncated, ms: event.ms } });
        break;
      case "error":
        this.set({ results: { status: "error", files, message: event.message } });
        break;
    }
  }

  /** Every occurrence in the results, in order. */
  targets(): Target[] {
    const files = this.state.results?.files ?? [];
    if (this.cache?.files !== files) this.cache = { files, targets: targetsOf(files) };
    return this.cache.targets;
  }

  setCurrent(current: number | null): void {
    if (current !== this.state.current) this.set({ current });
  }

  /** Syntax colors for this search's rows, in the theme and scheme of when they were first asked for. */
  tokens(): TokenStore {
    if (!this.tokenStore) {
      const theme = syntaxTheme();
      const scheme = this.deps.scheme();
      this.tokenStore = new TokenStore((path, lines) => this.deps.fetchTokens(path, lines, theme, scheme));
    }
    return this.tokenStore;
  }

  dispose(): void {
    this.release?.();
    this.release = null;
    this.listeners.clear();
  }
}

/** The sessions of this client, one per workspace. */
export class Sessions {
  private readonly sessions = new Map<string, SearchSession>();
  /** The scheme of the last theme a Search tab drew with. */
  scheme: "light" | "dark" | null = null;
  /** The editor mark color for the last Search tab's theme: its match color, fainter. */
  markColor: string | null = null;
  private readonly create: (workspaceId: string) => SearchSession;

  constructor(create: (workspaceId: string, sessions: Sessions) => SearchSession) {
    this.create = (workspaceId) => create(workspaceId, this);
  }

  get(workspaceId: string): SearchSession {
    let session = this.sessions.get(workspaceId);
    if (!session) this.sessions.set(workspaceId, (session = this.create(workspaceId)));
    return session;
  }

  dispose(): void {
    for (const session of this.sessions.values()) session.dispose();
    this.sessions.clear();
  }
}
