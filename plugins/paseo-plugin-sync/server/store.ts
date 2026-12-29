import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { StatePort } from "./ports";
import { emptyState, type ReplicaState } from "./replica";

const SAVE_DELAY_MS = 500;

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
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

export class StateFile implements StatePort {
  private readonly file: string;
  private latest: ReplicaState | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(file: string) {
    this.file = file;
  }

  save(state: ReplicaState): void {
    this.latest = state;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.write();
    }, SAVE_DELAY_MS);
  }

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.write();
  }

  private write(): Promise<void> {
    const state = this.latest;
    this.latest = null;
    if (!state) return this.writing;
    this.writing = this.writing.catch(() => undefined).then(() => writeJson(this.file, state));
    return this.writing;
  }
}
