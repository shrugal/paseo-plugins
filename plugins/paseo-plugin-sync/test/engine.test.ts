import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { Peer } from "../shared/contract";
import { DEFAULT_CONFIG, type SyncConfig } from "../shared/settings";
import { SyncEngine } from "../server/engine";
import { isObject, isRemoved, parseKey, type Entry, type JsonValue, type Scope } from "../server/entries";
import {
  WaitingError,
  type HostInfo,
  type LocalPort,
  type LocalView,
  type PeerConnection,
  type PeerTransport,
} from "../server/ports";
import { emptyState, Replica, type Digest } from "../server/replica";
import { DEMO, DEMO_SETTINGS, gitPlugin, settings } from "./helpers";

class FakeLocal implements LocalPort {
  readonly values = new Map<string, JsonValue>();
  readonly localOnly: string[] = [];
  private readonly listeners = new Set<() => void>();

  async snapshot(): Promise<LocalView> {
    const installed = [...this.values.keys()].flatMap((key) => {
      const parsed = parseKey(key);
      return parsed?.type === "plugin" ? [parsed.pluginId] : [];
    });
    return {
      values: new Map(this.values),
      installed: [...installed, ...this.localOnly],
      localOnly: [...this.localOnly],
      names: new Map(),
    };
  }

  async apply(entry: Entry, view: LocalView, scope: Scope): Promise<void> {
    const parsed = parseKey(entry.key);
    if (parsed?.type === "plugin") {
      if (isRemoved(entry.value)) {
        for (const key of [...this.values.keys()]) {
          if (key === entry.key || key.startsWith(`settings/${parsed.pluginId}/`)) this.values.delete(key);
        }
      } else {
        this.values.set(entry.key, entry.value);
      }
    } else {
      const local = view.values.get(entry.key);
      if (isObject(local) && isObject(entry.value) && local.version !== entry.value.version) {
        throw new WaitingError("settings versions differ");
      }
      this.values.set(entry.key, scope.apply(entry.key, entry.value, local));
    }
    this.changed();
  }

  watch(onChange: () => void): () => void {
    this.listeners.add(onChange);
    return () => this.listeners.delete(onChange);
  }

  set(key: string, value: JsonValue | null): void {
    if (value === null) this.values.delete(key);
    else this.values.set(key, value);
    this.changed();
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}

class Network {
  readonly engines = new Map<string, SyncEngine>();
  readonly links = new Map<string, Set<string>>();
  readonly online = new Set<string>();
  readonly open = new Set<FakeConnection>();

  link(from: string, to: string): void {
    this.links.set(from, (this.links.get(from) ?? new Set()).add(to));
  }

  transport(serverId: string): PeerTransport {
    return {
      hosts: async (): Promise<HostInfo[]> =>
        [...(this.links.get(serverId) ?? [])].map((peer) => ({
          serverId: peer,
          label: peer,
          online: this.online.has(peer),
        })),
      connect: async (peer: string): Promise<PeerConnection> => {
        const engine = this.engines.get(peer);
        if (!engine || !this.online.has(peer)) throw new Error(`${peer} is offline`);
        const connection = new FakeConnection(engine, peer, this);
        this.open.add(connection);
        return connection;
      },
    };
  }

  disconnect(serverId: string): void {
    this.online.delete(serverId);
    for (const connection of this.open) if (connection.peer === serverId) void connection.close();
  }
}

class FakeConnection implements PeerConnection {
  readonly closed: Promise<string | null>;
  readonly peer: string;
  private readonly engine: SyncEngine;
  private readonly network: Network;
  private readonly abort = new AbortController();
  private finish: (reason: string | null) => void = () => undefined;

  constructor(engine: SyncEngine, peer: string, network: Network) {
    this.engine = engine;
    this.peer = peer;
    this.network = network;
    this.closed = new Promise((resolve) => {
      this.finish = resolve;
    });
  }

  async exchange(input: { from: Peer; digest: Digest }): Promise<{ digest: Digest; entries: Entry[] }> {
    return clone(this.engine.exchange(clone(input)));
  }

  async push(input: { from: Peer; entries: Entry[] }): Promise<{ accepted: number }> {
    return this.engine.push(clone(input));
  }

  async feed(from: Peer, onEntries: (entries: Entry[]) => void): Promise<void> {
    this.engine.feed(
      from,
      async (event) => {
        if (!this.abort.signal.aborted) queueMicrotask(() => onEntries(clone(event.entries)));
      },
      this.abort.signal,
    );
  }

  async close(): Promise<void> {
    this.abort.abort();
    this.network.open.delete(this);
    this.finish("offline");
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const running: SyncEngine[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((engine) => engine.stop()));
});

function host(network: Network, serverId: string, config: Partial<SyncConfig> = {}) {
  const local = new FakeLocal();
  const engine = new SyncEngine({
    self: { serverId, label: serverId },
    replica: new Replica(emptyState(serverId)),
    local,
    transport: network.transport(serverId),
    store: { save: () => undefined, flush: async () => undefined },
    config: { ...DEFAULT_CONFIG, ...config },
    debounceMs: 0,
  });
  network.engines.set(serverId, engine);
  network.online.add(serverId);
  running.push(engine);
  return { local, engine };
}

async function eventually(check: () => void, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

async function online(engine: SyncEngine, peer: string): Promise<void> {
  await eventually(() => {
    const status = engine.status().peers.find((candidate) => candidate.serverId === peer);
    assert.equal(status?.status, "online");
  });
}

test("a plugin and its settings installed on one host appear on the other", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b");
  network.link("a", "b");
  a.engine.start();
  b.engine.start();
  await online(a.engine, "b");

  a.local.set(DEMO, gitPlugin("r1"));
  a.local.set(DEMO_SETTINGS, settings({ theme: "dark" }));
  await eventually(() => {
    assert.deepEqual(b.local.values.get(DEMO), gitPlugin("r1"));
    assert.deepEqual(b.local.values.get(DEMO_SETTINGS), settings({ theme: "dark" }));
  });
});

test("changes on the host without the link reach the other through its feed", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b");
  network.link("a", "b");
  a.engine.start();
  b.engine.start();
  await online(a.engine, "b");

  b.local.set(DEMO, gitPlugin("r2"));
  await eventually(() => assert.deepEqual(a.local.values.get(DEMO), gitPlugin("r2")));
  b.local.set(DEMO, null);
  await eventually(() => assert.equal(a.local.values.has(DEMO), false));
});

test("a host that was offline catches up when it reconnects", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b");
  network.link("a", "b");
  a.engine.start();
  b.engine.start();
  await online(a.engine, "b");

  network.disconnect("b");
  await eventually(() => assert.equal(a.engine.status().peers[0]?.status, "offline"));
  a.local.set(DEMO, gitPlugin("r3"));
  await a.engine.sync();
  assert.equal(b.local.values.has(DEMO), false);

  network.online.add("b");
  await a.engine.syncNow();
  await eventually(() => assert.deepEqual(b.local.values.get(DEMO), gitPlugin("r3")));
});

test("changes travel through a host in the middle", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b");
  const c = host(network, "c");
  network.link("a", "b");
  network.link("c", "b");
  for (const each of [a, b, c]) each.engine.start();
  await online(a.engine, "b");
  await online(c.engine, "b");

  a.local.set(DEMO, gitPlugin("r1"));
  await eventually(() => assert.deepEqual(c.local.values.get(DEMO), gitPlugin("r1")));
  c.local.set(DEMO_SETTINGS, settings({ theme: "light" }));
  await eventually(() => assert.deepEqual(a.local.values.get(DEMO_SETTINGS), settings({ theme: "light" })));
});

test("an excluded plugin is left alone, and its removal elsewhere does not remove it", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b", { excludePlugins: ["demo"] });
  b.local.values.set(DEMO, gitPlugin("mine"));
  network.link("a", "b");
  a.engine.start();
  b.engine.start();
  await online(a.engine, "b");

  a.local.set(DEMO, gitPlugin("r1"));
  await a.engine.sync();
  a.local.set(DEMO, null);
  await a.engine.sync();
  await b.engine.sync();
  assert.deepEqual(b.local.values.get(DEMO), gitPlugin("mine"));
  const status = b.engine.status().plugins.find((plugin) => plugin.id === "demo");
  assert.equal(status?.mode, "excluded");
});

test("settings from another plugin version wait and say why", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b");
  b.local.values.set(DEMO, gitPlugin("r1"));
  b.local.values.set(DEMO_SETTINGS, settings({ theme: "dark" }, 1));
  a.local.values.set(DEMO, gitPlugin("r1"));
  network.link("a", "b");
  a.engine.start();
  b.engine.start();
  await online(a.engine, "b");

  a.local.set(DEMO_SETTINGS, settings({ theme: "light" }, 2));
  await eventually(() => {
    const status = b.engine.status().plugins.find((plugin) => plugin.id === "demo");
    assert.match(status?.waiting ?? "", /versions differ/);
  });
  assert.deepEqual(b.local.values.get(DEMO_SETTINGS), settings({ theme: "dark" }, 1));
});

test("a host with sync off refuses, and the other host shows it", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b", { enabled: false });
  network.link("a", "b");
  a.engine.start();
  b.engine.start();
  await eventually(() => {
    const peer = a.engine.status().peers.find((candidate) => candidate.serverId === "b");
    assert.equal(peer?.status, "error");
    assert.match(peer?.detail ?? "", /Sync is off on b/);
  });
});

test("publishing this host's setup overrides what the others have", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b");
  a.local.values.set(DEMO, gitPlugin("old"));
  b.local.values.set(DEMO, gitPlugin("new"));
  network.link("a", "b");
  a.engine.start();
  await a.engine.sync();
  await new Promise((resolve) => setTimeout(resolve, 5));
  b.engine.start();
  await online(a.engine, "b");
  await eventually(() => assert.deepEqual(b.local.values.get(DEMO), gitPlugin("old")));

  b.local.values.set(DEMO, gitPlugin("new"));
  assert.ok((await b.engine.publishAll()) > 0);
  await eventually(() => assert.deepEqual(a.local.values.get(DEMO), gitPlugin("new")));
});
