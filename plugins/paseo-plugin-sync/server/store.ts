import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { StatePort } from "./ports";
import { emptyState, type ReplicaState } from "./replica";

const SAVE_DELAY_MS = 500;
const SAVE_RETRY_MS = 5_000;
/** Windows refuses to replace a file while another program, such as a virus scanner, has it open. */
const BUSY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const BUSY_RETRY_MS = [20, 50, 100, 200, 400];

export async function loadState(file: string, host: string): Promise<ReplicaState> {
  try {
    const state = JSON.parse(await readFile(file, "utf8")) as ReplicaState;
    if (state.version === 1 && state.host === host && state.entries && state.observed) {
      return { ...state, initializedAt: state.initializedAt ?? null };
    }
  } catch (error) {
    if ((error as { code?: string }).code !== "ENOENT") throw error;
  }
  return emptyState(host);
}

/** Replaces the file in one step, readable only by its owner. */
export async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
    await replaceFile(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function replaceFile(from: string, to: string): Promise<void> {
  for (const delay of BUSY_RETRY_MS) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (!BUSY_CODES.has((error as { code?: string }).code ?? "")) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
  await rename(from, to);
}

export class StateFile implements StatePort {
  private readonly file: string;
  private readonly retryMs: number;
  private closed = false;
  private latest: ReplicaState | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(file: string, retryMs = SAVE_RETRY_MS) {
    this.file = file;
    this.retryMs = retryMs;
  }

  save(state: ReplicaState): void {
    this.latest = state;
    this.schedule(SAVE_DELAY_MS);
  }

  /** Saves what is left and ends the retries. */
  async flush(): Promise<void> {
    this.closed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.writing.catch(() => undefined);
    await this.write();
  }

  private schedule(delayMs: number): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.write().catch((error: unknown) => {
        console.error("Could not save the sync state, trying again:", error);
        if (!this.closed) this.schedule(this.retryMs);
      });
    }, delayMs);
  }

  private write(): Promise<void> {
    this.writing = this.writing
      .catch(() => undefined)
      .then(async () => {
        const state = this.latest;
        if (!state) return;
        this.latest = null;
        try {
          await writeJson(this.file, state);
        } catch (error) {
          this.latest ??= state;
          throw error;
        }
      });
    return this.writing;
  }
}
