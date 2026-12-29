import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { SyncStatus } from "../shared/contract";
import { DEFAULT_CONFIG } from "../shared/settings";
import type { DaemonClientLike } from "../server/daemon";
import { SyncRuntime, type RuntimeOptions } from "../server/runtime";

test("a lost connection to the daemon is shown until it is back", async () => {
  const home = await mkdtemp(join(tmpdir(), "plugin-sync-runtime-"));
  let connection: (state: { status: string; reason?: string }) => void = () => undefined;
  let scans = 0;
  let openedHome = "";
  const client = {
    listPlugins: async () => {
      scans += 1;
      return [];
    },
    observeEvents: () => ({ subscribe: () => () => undefined, release: async () => undefined }),
    subscribeRawMessages: () => () => undefined,
    subscribeConnectionStatus: (listener: typeof connection) => {
      connection = listener;
      listener({ status: "connected" });
      return () => undefined;
    },
    close: async () => undefined,
  } as unknown as DaemonClientLike;
  const runtime = new SyncRuntime({
    settings: {
      read: async () => ({ status: "ready", values: DEFAULT_CONFIG, revision: "1" }),
      subscribe: () => () => undefined,
    } as unknown as RuntimeOptions["settings"],
    self: { serverId: "srv_a", label: "A" },
    dataDir: join(home, "plugin-data", "plugin-sync"),
    connect: async (from) => {
      openedHome = from;
      return { client, transport: null };
    },
  });
  let status: SyncStatus | null = null;
  const current = () => status as SyncStatus | null;
  runtime.watchStatus((next) => {
    status = next;
  });
  const reach = async (check: () => boolean) => {
    for (let attempt = 0; attempt < 200 && !check(); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(check(), JSON.stringify(current()));
  };
  try {
    runtime.start();
    await reach(() => current()?.state === "running" && scans > 0);
    assert.equal(openedHome, home);
    assert.equal(current()?.self?.serverId, "srv_a");

    connection({ status: "disconnected", reason: "socket closed" });
    assert.equal(current()?.state, "error");
    assert.match(current()?.error ?? "", /socket closed/);

    const before = scans;
    connection({ status: "connecting" });
    assert.equal(current()?.state, "error");
    connection({ status: "connected" });
    assert.equal(current()?.state, "running");
    assert.equal(current()?.error, null);
    await reach(() => scans > before);
  } finally {
    await runtime.stop();
    await rm(home, { recursive: true, force: true });
  }
});
