/** What the host dropdown knows about each host the app is connected to. */

export type HostStatus = "idle" | "connecting" | "online" | "offline" | "error";
export type Tone = "success" | "warning" | "danger" | "muted";

export interface HostEntry {
  serverId: string;
  label: string;
  status: HostStatus;
}

/** What one request to an online host found out. */
export interface Probe {
  /** The round trip of a small request, in milliseconds. */
  latencyMs: number;
  /** The host's Quick chats workspace, or null when it has none. */
  workspaceId: string | null;
}

export type ProbeState =
  { status: "pending" } | { status: "error"; error: string } | { status: "done"; probe: Probe };

export interface HostRow {
  serverId: string;
  label: string;
  /** The host whose Quick chats are open. */
  current: boolean;
  /** The status dot. */
  tone: Tone;
  /** The line under the name, with its icon. */
  detail: string;
  detailIcon: string;
  latency: string | null;
  /** Where picking the row goes; null when it can't be picked. */
  workspaceId: string | null;
}

export const STATUS_TONE: Record<HostStatus, Tone> = {
  online: "success",
  connecting: "warning",
  error: "danger",
  offline: "muted",
  idle: "muted",
};

const STATUS_DETAIL: Record<Exclude<HostStatus, "online">, { detail: string; icon: string }> = {
  connecting: { detail: "Connecting…", icon: "LoaderCircle" },
  error: { detail: "Can't connect", icon: "TriangleAlert" },
  offline: { detail: "Offline", icon: "CloudOff" },
  idle: { detail: "Not connected", icon: "CloudOff" },
};

/** "300µs" under a millisecond, "3ms" above, as Paseo's own host picker shows it. */
export function formatLatency(ms: number): string {
  if (ms < 1) return `${Math.max(1, Math.round(ms * 1000))}µs`;
  return `${Math.round(ms)}ms`;
}

const now = () => (typeof performance === "undefined" ? Date.now() : performance.now());

/** How long `request` takes, in milliseconds. */
export async function timeRequest(request: () => Promise<unknown>): Promise<number> {
  const started = now();
  await request();
  return now() - started;
}

/**
 * The fastest of `samples` requests, one after another. A single request can wait on the app while
 * it draws, which adds tens of milliseconds; the fastest is closest to the connection's own latency.
 */
export async function fastestRequest(request: () => Promise<unknown>, samples = 3): Promise<number> {
  let fastest = Infinity;
  for (let sample = 0; sample < samples; sample += 1) {
    fastest = Math.min(fastest, await timeRequest(request));
  }
  return fastest;
}

/**
 * One row per connected host, in the app's order, as Paseo's own host picker lists them. The
 * current host is always listed, also before the app reports it; another host can be picked once
 * it has a Quick chats workspace.
 */
export function hostRows(
  hosts: readonly HostEntry[],
  current: { id: string; label: string },
  probe: (serverId: string) => ProbeState | undefined,
): HostRow[] {
  const connected = hosts.filter((entry) => entry.status === "online" || entry.serverId === current.id);
  const listed = connected.some((entry) => entry.serverId === current.id)
    ? connected
    : [{ serverId: current.id, label: current.label, status: "online" as const }, ...connected];
  return listed.map((entry) => {
    const isCurrent = entry.serverId === current.id;
    const state = entry.status === "online" ? probe(entry.serverId) : undefined;
    const row = {
      serverId: entry.serverId,
      label: entry.label,
      current: isCurrent,
      tone: STATUS_TONE[entry.status],
      latency: state?.status === "done" ? formatLatency(state.probe.latencyMs) : null,
      workspaceId: null,
    };
    if (entry.status !== "online") {
      const { detail, icon } = STATUS_DETAIL[entry.status];
      return { ...row, detail, detailIcon: icon };
    }
    if (isCurrent) return { ...row, detail: "Open here", detailIcon: "MessagesSquare" };
    if (!state || state.status === "pending")
      return { ...row, detail: "Checking…", detailIcon: "LoaderCircle" };
    if (state.status === "error") return { ...row, detail: state.error, detailIcon: "TriangleAlert" };
    return state.probe.workspaceId
      ? { ...row, detail: "Quick chats", detailIcon: "MessagesSquare", workspaceId: state.probe.workspaceId }
      : { ...row, detail: "Quick Chat not installed", detailIcon: "MessageSquareOff" };
  });
}
