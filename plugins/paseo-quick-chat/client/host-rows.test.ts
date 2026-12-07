import { describe, expect, it } from "vitest";
import {
  fastestRequest,
  formatLatency,
  hostRows,
  timeRequest,
  type HostEntry,
  type ProbeState,
} from "./host-rows";

const hosts: HostEntry[] = [
  { serverId: "pc", label: "Desktop", status: "online" },
  { serverId: "nas", label: "NAS", status: "online" },
  { serverId: "laptop", label: "Laptop", status: "online" },
  { serverId: "old", label: "Old box", status: "offline" },
];
const current = { id: "pc", label: "Desktop" };

describe("the host dropdown's rows", () => {
  it("lists the connected hosts in the app's order, the current one checked with its latency", () => {
    const probes: Record<string, ProbeState> = {
      pc: { status: "done", probe: { latencyMs: 0.3, workspaceId: null } },
      nas: { status: "done", probe: { latencyMs: 3.2, workspaceId: "wks_nas" } },
      laptop: { status: "done", probe: { latencyMs: 41, workspaceId: null } },
    };
    const rows = hostRows(hosts, current, (id) => probes[id]);
    expect(
      rows.map(({ label, current, tone, detail, latency, workspaceId }) => ({
        label,
        current,
        tone,
        detail,
        latency,
        workspaceId,
      })),
    ).toEqual([
      {
        label: "Desktop",
        current: true,
        tone: "success",
        detail: "Open here",
        latency: "300µs",
        workspaceId: null,
      },
      {
        label: "NAS",
        current: false,
        tone: "success",
        detail: "Quick chats",
        latency: "3ms",
        workspaceId: "wks_nas",
      },
      {
        label: "Laptop",
        current: false,
        tone: "success",
        detail: "Quick Chat not installed",
        latency: "41ms",
        workspaceId: null,
      },
    ]);
  });

  it("can't pick a host while it is checked or when the check failed", () => {
    const rows = hostRows(hosts.slice(0, 3), current, (id) =>
      id === "nas"
        ? { status: "pending" }
        : id === "laptop"
          ? { status: "error", error: "Timed out" }
          : undefined,
    );
    expect(rows.slice(1).map(({ detail, workspaceId }) => ({ detail, workspaceId }))).toEqual([
      { detail: "Checking…", workspaceId: null },
      { detail: "Timed out", workspaceId: null },
    ]);
  });

  it("leaves out hosts that aren't connected, except the current one", () => {
    const rows = hostRows(
      [
        { serverId: "pc", label: "Desktop", status: "connecting" },
        { serverId: "nas", label: "NAS", status: "connecting" },
        { serverId: "old", label: "Old box", status: "offline" },
        { serverId: "broken", label: "Broken", status: "error" },
      ],
      current,
      () => undefined,
    );
    expect(rows.map(({ label, tone, detail }) => ({ label, tone, detail }))).toEqual([
      { label: "Desktop", tone: "warning", detail: "Connecting…" },
    ]);
  });

  it("lists the current host before the app reports it", () => {
    const rows = hostRows([], current, () => undefined);
    expect(rows.map(({ label, current }) => ({ label, current }))).toEqual([
      { label: "Desktop", current: true },
    ]);
  });
});

describe("latency", () => {
  it("shows microseconds under a millisecond and whole milliseconds above", () => {
    expect(formatLatency(0.3)).toBe("300µs");
    expect(formatLatency(0.0001)).toBe("1µs");
    expect(formatLatency(3.4)).toBe("3ms");
    expect(formatLatency(120.6)).toBe("121ms");
  });

  it("is the fastest of several requests", async () => {
    const delays = [30, 2, 15];
    const ms = await fastestRequest(() => new Promise((resolve) => setTimeout(resolve, delays.shift())));
    expect(delays.length).toBe(0);
    expect(ms).toBeLessThan(14);
  });

  it("is measured around the request", async () => {
    const ms = await timeRequest(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(ms).toBeGreaterThanOrEqual(15);
    expect(ms).toBeLessThan(1000);
  });
});
