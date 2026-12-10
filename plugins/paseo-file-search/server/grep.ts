import { execCommand, spawnProcess, terminateProcess } from "@getpaseo/plugin/server";
import { MAX_MATCHES, type FileMatches, type SearchOptions } from "../shared/contract";
import { pathspecs } from "./globs";
import { createMatcher } from "../shared/matcher";
import { showLine } from "./match";

/** How often streamed matches go out, and how many make a batch go out at once. */
const FLUSH_MS = 100;
const BATCH_MATCHES = 300;

export interface GrepLine {
  path: string;
  line: number;
  text: string;
}

/**
 * Reads `git grep -z -n` output, `path NUL line NUL text LF`, from chunks cut anywhere. Paths come
 * verbatim, so a path may hold a line feed; the text cannot.
 */
export class GrepParser {
  private pending: Buffer[] = [];

  push(chunk: Buffer): GrepLine[] {
    // A record ends at a line feed, so a chunk without one completes nothing. Waiting for it keeps a
    // long minified line from being copied once per chunk.
    if (!chunk.includes(10)) {
      this.pending.push(chunk);
      return [];
    }
    const data = this.pending.length ? Buffer.concat([...this.pending, chunk]) : chunk;
    const lines: GrepLine[] = [];
    let start = 0;
    for (;;) {
      const pathEnd = data.indexOf(0, start);
      const numberEnd = pathEnd === -1 ? -1 : data.indexOf(0, pathEnd + 1);
      const textEnd = numberEnd === -1 ? -1 : data.indexOf(10, numberEnd + 1);
      if (textEnd === -1) break;
      let text = data.toString("utf8", numberEnd + 1, textEnd);
      if (text.endsWith("\r")) text = text.slice(0, -1);
      lines.push({
        path: data.toString("utf8", start, pathEnd),
        line: Number(data.toString("latin1", pathEnd + 1, numberEnd)),
        text,
      });
      start = textEnd + 1;
    }
    this.pending = start < data.length ? [data.subarray(start)] : [];
    return lines;
  }
}

export interface GrepMode {
  /** The workspace is inside a Git work tree; otherwise `--no-index` searches it as a folder. */
  repository: boolean;
  /** Git has PCRE for `-P`; otherwise regexes use `-E`. */
  pcre: boolean;
}

export function grepArgs(options: SearchOptions, mode: GrepMode): string[] {
  return [
    // Settings that would change the output format or the paths.
    "-c",
    "grep.column=false",
    "-c",
    "grep.fullName=false",
    "grep",
    "-z",
    "-n",
    "-I",
    "--no-color",
    ...(mode.repository ? ["--untracked"] : ["--no-index", "--exclude-standard"]),
    ...(options.caseSensitive ? [] : ["-i"]),
    ...(options.wholeWord ? ["-w"] : []),
    options.regex ? (mode.pcre ? "-P" : "-E") : "-F",
    "-e",
    options.query,
    "--",
    ...pathspecs(options.include, options.exclude),
  ];
}

async function isRepository(directory: string): Promise<boolean> {
  try {
    const { stdout } = await execCommand("git", ["rev-parse", "--is-inside-work-tree"], { cwd: directory });
    return stdout.trim() === "true";
  } catch {
    return false;
  }
}

/** Learned from the first regex search, for this plugin process. */
let pcre = true;

export interface SearchRequest {
  directory: string;
  options: SearchOptions;
  signal: AbortSignal;
  /** Receives batches in order; the next batch waits for it. */
  onFiles(files: FileMatches[]): Promise<void>;
}

export class SearchError extends Error {}

/** Streams matches through `onFiles` until Git is done, `MAX_MATCHES` is reached or `signal` aborts. */
export async function search(request: SearchRequest): Promise<{ truncated: boolean }> {
  const repository = await isRepository(request.directory);
  for (;;) {
    const mode = { repository, pcre };
    const result = await runGrep(request, mode);
    if (result.kind === "done") return { truncated: result.truncated };
    if (request.options.regex && mode.pcre && /USE_LIBPCRE|Perl-compatible/i.test(result.message)) {
      pcre = false;
      continue;
    }
    throw new SearchError(result.message);
  }
}

type GrepResult = { kind: "done"; truncated: boolean } | { kind: "failed"; message: string };

function runGrep(request: SearchRequest, mode: GrepMode): Promise<GrepResult> {
  const { directory, options, signal } = request;
  const matcher = createMatcher(options);
  const parser = new GrepParser();
  let batch: FileMatches[] = [];
  let batched = 0;
  let sending = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let count = 0;
  let truncated = false;
  let stopped = false;
  let stderr = "";

  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (batch.length === 0) return;
    const files = batch;
    batch = [];
    batched = 0;
    // A failed push means the subscriber left; the search still has to settle.
    sending = sending
      .then(() => (signal.aborted ? undefined : request.onFiles(files)))
      .catch(() => undefined);
  };

  return new Promise<GrepResult>((resolve) => {
    if (signal.aborted) return resolve({ kind: "done", truncated: false });
    const child = spawnProcess("git", grepArgs(options, mode), { cwd: directory, stdio: "pipe" });
    const stop = () => {
      if (stopped) return;
      stopped = true;
      void terminateProcess(child).catch(() => child.kill());
    };
    signal.addEventListener("abort", stop, { once: true });

    child.stdout.on("data", (chunk: Buffer) => {
      if (stopped) return;
      for (const hit of parser.push(chunk)) {
        const match = showLine(hit.line, hit.text, matcher(hit.text));
        const last = batch[batch.length - 1];
        if (last?.path === hit.path) last.matches.push(match);
        else batch.push({ path: hit.path, matches: [match] });
        count += 1;
        batched += 1;
        if (count >= MAX_MATCHES) {
          truncated = true;
          stop();
          break;
        }
      }
      if (batched >= BATCH_MATCHES) flush();
      else timer ??= setTimeout(flush, FLUSH_MS);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 4000) stderr += chunk.toString("utf8");
    });

    let settled = false;
    const settle = (result: GrepResult) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", stop);
      flush();
      void sending.then(() => resolve(result));
    };
    child.on("error", (error: NodeJS.ErrnoException) => {
      settle({
        kind: "failed",
        message:
          error.code === "ENOENT"
            ? "Git is not installed on this host. Search runs `git grep`."
            : `Git could not start: ${error.message}`,
      });
    });
    child.on("close", (code) => {
      // 1 is Git's "nothing found"; a stopped search ends however Git was ended.
      if (stopped || code === 0 || code === 1) return settle({ kind: "done", truncated });
      settle({ kind: "failed", message: cleanError(stderr) || `git grep exited with code ${code}.` });
    });
  });
}

/** Git's message without its `fatal:` prefixes and usage text. */
export function cleanError(stderr: string): string {
  return stderr
    .split("\n")
    .map((line) => line.replace(/^(fatal|error):\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(" ");
}
