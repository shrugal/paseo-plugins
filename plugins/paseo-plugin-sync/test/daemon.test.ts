import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { DaemonPeerTransport, ownerEndpoint, type DaemonClientLike } from "../server/daemon";
import type { HostInfo } from "../server/ports";

let home = "";

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "plugin-sync-home-"));
});

afterEach(() => rm(home, { recursive: true, force: true }));

const write = (file: string, value: unknown) => writeFile(join(home, file), JSON.stringify(value));

test("the daemon is reached over its private endpoint, not its network address", async () => {
  await write("paseo.pid", { pid: 1, listen: "127.0.0.1:6767", ownerEndpoint: "/run/owner.sock" });
  assert.equal(await ownerEndpoint(home), "/run/owner.sock");
});

test("a worker's endpoint counts only for the supervisor that runs it", async () => {
  await write("paseo.pid", { pid: 1, listen: "127.0.0.1:6767" });
  await write("worker-owner-endpoint.json", { supervisorPid: 1, ownerEndpoint: "/run/worker.sock" });
  assert.equal(await ownerEndpoint(home), "/run/worker.sock");

  await write("worker-owner-endpoint.json", { supervisorPid: 2, ownerEndpoint: "/run/worker.sock" });
  await assert.rejects(ownerEndpoint(home), /no private local address/);
});

test("a daemon that publishes nothing is reported", async () => {
  await assert.rejects(ownerEndpoint(home), /no private local address/);
});

test("host changes arrive from the daemon without asking again", () => {
  const host = {
    registrationId: "hst_1",
    serverId: "srv_b",
    label: null,
    enabled: true,
    status: "connecting" as const,
    targetDescription: "b:6767",
    lastOnlineAt: null,
    error: null,
  };
  const directory = (status: "connecting" | "online") => ({
    self: { serverId: "srv_a", label: "A" },
    hosts: [{ ...host, status }],
  });
  let released = false;
  const client = {
    observeHosts: () => ({
      ready: Promise.resolve(),
      subscribe: (observer: { snapshot(value: unknown): void; update(message: unknown): void }) => {
        observer.snapshot(directory("connecting"));
        observer.update({ type: "hosts.changed", payload: { directory: directory("online") } });
        return () => undefined;
      },
      release: async () => {
        released = true;
      },
    }),
  } as unknown as DaemonClientLike;
  const seen: HostInfo[][] = [];
  const stop = new DaemonPeerTransport({} as never, client).watchHosts((hosts) => seen.push(hosts));
  assert.deepEqual(
    seen.map(([first]) => [first?.label, first?.status]),
    [
      ["b:6767", "connecting"],
      ["b:6767", "online"],
    ],
  );
  stop();
  assert.equal(released, true);
});
