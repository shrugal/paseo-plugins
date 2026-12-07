import { cleanMessage } from "../shared/errors";
import { WaitingError } from "./ports";

export { cleanMessage };

export type FailureKind = "network" | "waiting" | "error";

export interface FailureInfo {
  kind: FailureKind;
  reason: string;
  store: string | null;
}

const NETWORK =
  /could not reach|fetch failed|timed? ?out|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|socket hang up|could not resolve host|unable to access/i;

export function describeFailure(error: unknown): FailureInfo {
  const reason = cleanMessage(error);
  if (error instanceof WaitingError) return { kind: "waiting", reason, store: null };
  const registry = /Could not reach plugin registry (\S+?)\.?(\s|$)/.exec(reason);
  if (registry) {
    const store = hostOf(registry[1] ?? "");
    return { kind: "network", reason: `The plugin store ${store} did not answer`, store };
  }
  return { kind: NETWORK.test(reason) ? "network" : "error", reason, store: null };
}

export function retryDelay(kind: FailureKind, attempts: number, baseMs: number): number {
  const step = 2 ** Math.max(0, attempts - 1);
  if (kind === "waiting") return 0;
  if (kind === "network") return Math.min(baseMs * step, baseMs * 30);
  return Math.min(baseMs * 6 * step, baseMs * 90);
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
