import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { Peer } from "../shared/contract";
import { DEFAULT_CONFIG, type SyncConfig } from "../shared/settings";
import { SyncEngine } from "../server/engine";
import {
  isObject,
  isRemoved,
  parseKey,
  type Entry,
  type JsonObject,
  type JsonValue,
  type Scope,
} from "../server/entries";
import {
  WaitingError,
  type HostInfo,
  type KeepSettings,
  type LocalPort,
  type LocalView,
  type PeerConnection,
  type PeerTransport,
} from "../server/ports";
import { emptyState, Replica, type Digest } from "../server/replica";
import { DEMO, DEMO_SETTINGS, gitPlugin, registryPlugin, settings } from "./helpers";

class FakeLocal implements LocalPort {
  readonly values = new Map<string, JsonValue>();
  readonly localOnly: string[] = [];
  readonly attempts: string[] = [];
  storeDown = false;
  /** Fails the next install after the old source was removed, as a download that breaks off does. */
  failInstall = false;
  /** What the plugin's schema makes of saved settings: filled in defaults, dropped unknown fields. */
  schema: (values: JsonObject) => JsonObject = (values) => values;
  private readonly previous = new Map<string, JsonValue>();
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
      sources: new Map(
        this.localOnly.map((id) => [
          id,
          { label: `/src/${id}`, folder: `/src/${id}`, hasPrevious: this.previous.has(id) },
        ]),
      ),
    };
  }

  async useFolder(pluginId: string): Promise<void> {
    const value = this.values.get(`plugin/${pluginId}`);
    if (value) this.previous.set(pluginId, value);
    this.values.delete(`plugin/${pluginId}`);
    this.localOnly.push(pluginId);
    this.changed();
  }

  async usePrevious(pluginId: string): Promise<boolean> {
    const value = this.previous.get(pluginId);
    if (!value) return false;
    this.localOnly.splice(this.localOnly.indexOf(pluginId), 1);
    this.values.set(`plugin/${pluginId}`, value);
    this.changed();
    return true;
  }

  async reinstall(pluginId: string, value: JsonValue, keep: KeepSettings): Promise<void> {
    this.localOnly.splice(this.localOnly.indexOf(pluginId), 1);
    for (const [key, stored] of [...this.values]) {
      if (key.startsWith(`settings/${pluginId}/`) && !keep(key, stored)) this.values.delete(key);
    }
    this.values.set(`plugin/${pluginId}`, value);
    this.changed();
  }

  async apply(entry: Entry, view: LocalView, scope: Scope): Promise<JsonValue | void> {
    const parsed = parseKey(entry.key);
    this.attempts.push(entry.key);
    if (
      this.storeDown &&
      isObject(entry.value) &&
      isObject(entry.value.source) &&
      entry.value.source.registry
    ) {
      throw new Error(
        `Request failed: Could not reach plugin registry https://plugins.example.com/plugins/${parsed?.pluginId}.json. ` +
          "Retry or use an explicit npm: or github: source. requestType=plugin.source.install.request code=handler_error",
      );
    }
    if (parsed?.type === "plugin") {
      if (isRemoved(entry.value)) {
        for (const key of [...this.values.keys()]) {
          if (key === entry.key || key.startsWith(`settings/${parsed.pluginId}/`)) this.values.delete(key);
        }
      } else if (this.failInstall) {
        this.failInstall = false;
        this.values.delete(entry.key);
        this.changed();
        throw new Error("fetch failed");
      } else {
        this.values.set(entry.key, entry.value);
      }
    } else {
      const local = view.values.get(entry.key);
      if (isObject(local) && isObject(entry.value) && local.version !== entry.value.version) {
        throw new WaitingError("settings versions differ");
      }
      const merged = scope.apply(entry.key, entry.value, local) as { version: number; values: JsonObject };
      const stored = { ...merged, values: this.schema(merged.values) };
      this.values.set(entry.key, stored);
      this.changed();
      return stored;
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

interface Registration {
  registrationId: string;
  serverId: string;
  label: string | null;
  enabled: boolean;
}

class Network {
  readonly engines = new Map<string, SyncEngine>();
  readonly registrations = new Map<string, Registration[]>();
  readonly online = new Set<string>();
  readonly open = new Set<FakeConnection>();
  readonly watchers = new Set<() => void>();
  private next = 0;

  link(from: string, to: string, label: string | null = null): string {
    const registration = { registrationId: `hst_${(this.next += 1)}`, serverId: to, label, enabled: true };
    this.registrations.set(from, [...(this.registrations.get(from) ?? []), registration]);
    return registration.registrationId;
  }

  transport(serverId: string): PeerTransport {
    const own = () => this.registrations.get(serverId) ?? [];
    const find = (registrationId: string) => {
      const registration = own().find((candidate) => candidate.registrationId === registrationId);
      if (!registration) throw new Error(`Unknown host ${registrationId}`);
      return registration;
    };
    const hosts = (): HostInfo[] =>
      own().map((registration) => ({
        registrationId: registration.registrationId,
        serverId: registration.serverId,
        label: registration.label ?? registration.serverId,
        target: `fake://${registration.serverId}`,
        enabled: registration.enabled,
        status: !registration.enabled
          ? "disabled"
          : this.online.has(registration.serverId)
            ? "online"
            : "offline",
        error: null,
        lastOnlineAt: null,
      }));
    return {
      hosts: async () => hosts(),
      watchHosts: (onHosts) => {
        const watcher = () => onHosts(hosts());
        this.watchers.add(watcher);
        queueMicrotask(watcher);
        return () => this.watchers.delete(watcher);
      },
      connect: async (peer: string): Promise<PeerConnection> => {
        const engine = this.engines.get(peer);
        if (!engine || !this.online.has(peer)) throw new Error(`${peer} is offline`);
        const connection = new FakeConnection(engine, peer, this);
        this.open.add(connection);
        return connection;
      },
      addHost: async ({ connection, label }) =>
        this.link(serverId, connection.replace("fake://", ""), label ?? null),
      updateHost: async (registrationId, changes) => {
        const registration = find(registrationId);
        if (changes.label !== undefined) registration.label = changes.label;
        if (changes.enabled !== undefined) registration.enabled = changes.enabled;
      },
      removeHost: async (registrationId) => {
        find(registrationId);
        this.registrations.set(
          serverId,
          own().filter((candidate) => candidate.registrationId !== registrationId),
        );
      },
      pairingLink: async () => ({ url: `fake://${serverId}`, relayEnabled: false }),
    };
  }

  connect(serverId: string): void {
    this.online.add(serverId);
    for (const watcher of this.watchers) watcher();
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

  endFromPeer(): void {
    this.finish("The other host ended the sync feed");
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const running: SyncEngine[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((engine) => engine.stop()));
});

function host(network: Network, serverId: string, config: Partial<SyncConfig> = {}, removalDelayMs = 0) {
  const local = new FakeLocal();
  const replica = new Replica(emptyState(serverId), Date.now, removalDelayMs);
  const engine = new SyncEngine({
    self: { serverId, label: serverId },
    replica,
    local,
    transport: network.transport(serverId),
    store: { save: () => undefined, flush: async () => undefined },
    config: { ...DEFAULT_CONFIG, ...config },
    debounceMs: 0,
    retryMs: 40,
  });
  network.engines.set(serverId, engine);
  network.online.add(serverId);
  running.push(engine);
  return { local, engine, replica };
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

function linkTo(engine: SyncEngine, peer: string) {
  return engine.status().hosts.find((candidate) => candidate.serverId === peer)?.sync ?? null;
}

/** Waits for the link and the first scan, so a change made next counts as a change, not as the existing setup. */
async function online(engine: SyncEngine, peer: string): Promise<void> {
  await eventually(() => assert.equal(linkTo(engine, peer)?.status, "online"));
  await engine.sync();
}

/** Waits until both hosts have scanned what they started with and applied it to each other. */
async function settled(...engines: SyncEngine[]): Promise<void> {
  for (let round = 0; round < 2; round += 1) for (const engine of engines) await engine.sync();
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

test("each settings group lists every field name it knows for the field picker", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b", { excludeSettings: ["demo/prefs.path"] });
  a.local.values.set(DEMO, gitPlugin("r1"));
  b.local.values.set(DEMO, gitPlugin("r1"));
  b.local.values.set(DEMO_SETTINGS, settings({ path: "/here" }));
  network.link("a", "b");
  a.engine.start();
  b.engine.start();
  await online(a.engine, "b");
  await settled(a.engine, b.engine);

  a.local.set(DEMO_SETTINGS, settings({ theme: "dark", font: "mono" }));
  await eventually(() => {
    const status = b.engine.status().plugins.find((plugin) => plugin.id === "demo");
    assert.deepEqual(status?.settings, [
      { id: "prefs", excluded: false, fields: ["path"], allFields: ["font", "path", "theme"] },
    ]);
  });
});

test("a plugin whose settings all stay on one host is installed there with that host's settings", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b", { excludeSettings: ["demo/*"] });
  b.local.values.set(DEMO_SETTINGS, settings({ theme: "light" }));
  network.link("a", "b");
  a.engine.start();
  b.engine.start();
  await online(a.engine, "b");

  a.local.set(DEMO, gitPlugin("r1"));
  a.local.set(DEMO_SETTINGS, settings({ theme: "dark" }));
  await eventually(() => assert.deepEqual(b.local.values.get(DEMO), gitPlugin("r1")));
  b.local.set(DEMO_SETTINGS, settings({ theme: "blue" }));
  await b.engine.sync();
  assert.deepEqual(b.local.values.get(DEMO_SETTINGS), settings({ theme: "blue" }));
  assert.deepEqual(a.local.values.get(DEMO_SETTINGS), settings({ theme: "dark" }));
  const status = b.engine.status().plugins.find((plugin) => plugin.id === "demo");
  assert.equal(status?.mode, "synced");
  assert.equal(status?.allSettingsExcluded, true);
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
  await eventually(() => assert.equal(linkTo(a.engine, "b")?.status, "offline"));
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

test("a plugin every host turned off takes the version of the host that turns it back on", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b");
  a.local.values.set(DEMO, gitPlugin("r1"));
  network.link("a", "b");
  a.engine.start();
  b.engine.start();
  await online(a.engine, "b");
  await eventually(() => assert.deepEqual(b.local.values.get(DEMO), gitPlugin("r1")));
  await eventually(() => assert.equal(a.replica.syncedElsewhere(DEMO), true));

  const off = { ...DEFAULT_CONFIG, excludePlugins: ["demo"] };
  a.engine.configure(off);
  b.engine.configure(off);
  await eventually(() => assert.equal(a.replica.syncedElsewhere(DEMO), false));
  a.local.set(DEMO, gitPlugin("r2"));
  await a.engine.sync();
  a.engine.configure({ ...DEFAULT_CONFIG });
  await a.engine.sync();
  assert.deepEqual(a.local.values.get(DEMO), gitPlugin("r2"));
  assert.deepEqual(a.replica.entry(DEMO)?.value, gitPlugin("r2"));
  assert.deepEqual(b.local.values.get(DEMO), gitPlugin("r1"));

  b.engine.configure({ ...DEFAULT_CONFIG });
  await eventually(() => assert.deepEqual(b.local.values.get(DEMO), gitPlugin("r2")));
});

test("a plugin turned back on while another host syncs it takes the shared version", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b");
  a.local.values.set(DEMO, gitPlugin("r1"));
  network.link("a", "b");
  a.engine.start();
  b.engine.start();
  await online(a.engine, "b");
  await eventually(() => assert.deepEqual(b.local.values.get(DEMO), gitPlugin("r1")));
  await eventually(() => assert.equal(a.replica.syncedElsewhere(DEMO), true));

  a.engine.configure({ ...DEFAULT_CONFIG, excludePlugins: ["demo"] });
  a.local.set(DEMO, gitPlugin("r2"));
  await a.engine.sync();
  a.engine.configure({ ...DEFAULT_CONFIG });
  await eventually(() => assert.deepEqual(a.local.values.get(DEMO), gitPlugin("r1")));
  assert.deepEqual(b.local.values.get(DEMO), gitPlugin("r1"));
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
  await settled(a.engine, b.engine);

  a.local.set(DEMO_SETTINGS, settings({ theme: "light" }, 2));
  await eventually(() => {
    const status = b.engine.status().plugins.find((plugin) => plugin.id === "demo");
    assert.match(status?.note?.text ?? "", /versions differ/);
    assert.equal(status?.note?.tone, "waiting");
  });
  assert.deepEqual(b.local.values.get(DEMO_SETTINGS), settings({ theme: "dark" }, 1));
});

test("a change made right after a plugin's first synced settings is kept", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b");
  a.local.values.set(DEMO, gitPlugin("r1"));
  b.local.values.set(DEMO, gitPlugin("r1"));
  network.link("a", "b");
  a.engine.start();
  b.engine.start();
  await online(a.engine, "b");
  await settled(a.engine, b.engine);

  const apply = b.local.apply.bind(b.local);
  b.local.apply = async (entry, view, scope) => {
    const stored = await apply(entry, view, scope);
    b.local.apply = apply;
    b.local.set(DEMO_SETTINGS, settings({ theme: "blue" }));
    return stored;
  };
  a.local.set(DEMO_SETTINGS, settings({ theme: "dark" }));
  await eventually(() => {
    assert.deepEqual(a.local.values.get(DEMO_SETTINGS), settings({ theme: "blue" }));
    assert.deepEqual(b.local.values.get(DEMO_SETTINGS), settings({ theme: "blue" }));
  });
});

test("a host that comes online is linked as soon as Paseo reports it", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b");
  network.online.delete("b");
  network.link("a", "b");
  a.engine.start();
  b.engine.start();
  await eventually(() => assert.equal(linkTo(a.engine, "b")?.status, "offline"));

  network.connect("b");
  await online(a.engine, "b");
});

test("a host with sync off refuses, and the other host shows it", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b", { enabled: false });
  network.link("a", "b");
  a.engine.start();
  b.engine.start();
  await eventually(() => {
    assert.equal(linkTo(a.engine, "b")?.status, "error");
    assert.match(linkTo(a.engine, "b")?.detail ?? "", /Sync is off on b/);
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

test("a host added on the screen is linked at once, and removing it closes the link", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b");
  a.engine.start();
  b.engine.start();
  const registrationId = await a.engine.addHost({ connection: "fake://b", label: "Server" });
  await online(a.engine, "b");
  const added = a.engine.status().hosts[0];
  assert.equal(added?.label, "Server");
  assert.equal(added?.connection, "online");
  await eventually(() => {
    const [fromA] = b.engine.status().hosts;
    assert.equal(fromA?.registrationId, null);
    assert.equal(fromA?.serverId, "a");
    assert.equal(fromA?.linkedFromThere, true);
    assert.equal(fromA?.sync?.status, "online");
  });

  await a.engine.removeHost(registrationId);
  assert.deepEqual(a.engine.status().hosts, []);
  await eventually(() => assert.equal(b.engine.status().hosts[0]?.sync?.status, "offline"));
});

test("turning a host off closes its link but keeps it in the list", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b");
  const registrationId = network.link("a", "b");
  a.engine.start();
  b.engine.start();
  await online(a.engine, "b");

  await a.engine.updateHost(registrationId, { enabled: false, label: "Old box" });
  const [entry] = a.engine.status().hosts;
  assert.equal(entry?.enabled, false);
  assert.equal(entry?.connection, "disabled");
  assert.equal(entry?.label, "Old box");
  assert.equal(entry?.sync, null);

  await a.engine.updateHost(registrationId, { enabled: true });
  await online(a.engine, "b");
});

test("a host left out of the chosen hosts stays listed but is not synced", async () => {
  const network = new Network();
  const a = host(network, "a", { peers: "selected", selectedPeers: [] });
  const b = host(network, "b");
  network.link("a", "b");
  a.engine.start();
  b.engine.start();
  await eventually(() => assert.equal(a.engine.status().hosts[0]?.connection, "online"));
  const [entry] = a.engine.status().hosts;
  assert.equal(entry?.selected, false);
  assert.equal(entry?.sync, null);

  a.engine.configure({ ...DEFAULT_CONFIG, peers: "selected", selectedPeers: ["b"] });
  await online(a.engine, "b");
});

test("when the plugin store does not answer, the other store installs wait and all retry with backoff", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b");
  for (const id of ["one", "two", "three"]) a.local.values.set(`plugin/${id}`, registryPlugin("1.0.0"));
  b.local.storeDown = true;
  network.link("a", "b");
  a.engine.start();
  await a.engine.sync();
  b.engine.start();
  await online(a.engine, "b");

  await eventually(() => {
    const notes = b.engine.status().plugins.map((plugin) => plugin.note);
    assert.equal(notes.length, 3);
    for (const note of notes) {
      assert.equal(note?.tone, "waiting");
      assert.equal(note?.text, "The plugin store plugins.example.com did not answer");
      assert.ok(note?.retryAt);
    }
  });
  const firstRound = b.local.attempts.length;
  assert.equal(
    new Set(b.local.attempts.slice(0, firstRound)).size,
    1,
    "only one install tried while the store is down",
  );
  assert.match(
    b.engine.status().activity[0]?.text ?? "",
    /The plugin store plugins\.example\.com did not answer\. 3 plugins wait for it\. Next try in \d+ s\./,
  );

  b.local.storeDown = false;
  await eventually(() => {
    for (const id of ["one", "two", "three"])
      assert.deepEqual(b.local.values.get(`plugin/${id}`), registryPlugin("1.0.0"));
  });
  assert.ok(b.engine.status().plugins.every((plugin) => plugin.note === null));
});

test("a host both sides added is listed once", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b");
  network.link("a", "b");
  network.link("b", "a");
  a.engine.start();
  b.engine.start();
  await online(a.engine, "b");
  await eventually(() => {
    const hosts = a.engine.status().hosts;
    assert.equal(hosts.length, 1);
    assert.ok(hosts[0]?.registrationId);
    assert.equal(hosts[0]?.linkedFromThere, true);
  });
});

test("a link the other host ended is closed, not left open", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b");
  network.link("a", "b");
  a.engine.start();
  b.engine.start();
  await online(a.engine, "b");
  const [connection] = [...network.open];
  assert.ok(connection);

  connection.endFromPeer();
  await eventually(() => assert.equal(linkTo(a.engine, "b")?.status, "offline"));
  await eventually(() => assert.equal(network.open.size, 0));
});

test("a plugin switched to a local folder stays on the other host, and switching back sends nothing", async () => {
  const network = new Network();
  const a = host(network, "a", {}, 0);
  const b = host(network, "b");
  network.link("a", "b");
  a.local.set(DEMO, gitPlugin("r1"));
  a.local.set(DEMO_SETTINGS, settings({ theme: "dark" }));
  a.engine.start();
  b.engine.start();
  await eventually(() => assert.deepEqual(b.local.values.get(DEMO_SETTINGS), settings({ theme: "dark" })));
  const stamp = b.replica.entry(DEMO)?.stamp;

  await a.engine.useFolder("demo", "/src/demo");
  await settled(a.engine, b.engine);
  const switched = a.engine.status().plugins.find((plugin) => plugin.id === "demo");
  assert.equal(switched?.mode, "local");
  assert.equal(switched?.source, "/src/demo");
  assert.equal(switched?.restore, "synced");
  assert.deepEqual(b.local.values.get(DEMO), gitPlugin("r1"));

  b.local.set(DEMO, gitPlugin("r2"));
  await eventually(() => assert.deepEqual(a.replica.entry(DEMO)?.value, gitPlugin("r2")));
  await settled(a.engine, b.engine);
  assert.equal(a.local.values.has(DEMO), false);

  await a.engine.leaveFolder("demo");
  await eventually(() => assert.deepEqual(a.local.values.get(DEMO), gitPlugin("r2")));
  assert.equal(a.replica.entry(DEMO)?.stamp.host, "b");
  assert.notDeepEqual(a.replica.entry(DEMO)?.stamp, stamp);
});

test("a plugin first installed from a folder can be replaced with the version the other host syncs", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b");
  network.link("a", "b");
  a.local.localOnly.push("demo");
  a.local.set(DEMO_SETTINGS, settings({ theme: "local" }, 2));
  b.local.set(DEMO, gitPlugin("r1"));
  b.local.set(DEMO_SETTINGS, settings({ theme: "dark" }));
  a.engine.start();
  b.engine.start();
  await online(a.engine, "b");
  await eventually(() => assert.ok(a.replica.entry(DEMO_SETTINGS)));
  assert.equal(a.engine.status().plugins[0]?.restore, "synced");
  await a.engine.leaveFolder("demo");
  await eventually(() => assert.deepEqual(a.local.values.get(DEMO_SETTINGS), settings({ theme: "dark" })));
  assert.deepEqual(a.local.values.get(DEMO), gitPlugin("r1"));
  assert.deepEqual(b.local.values.get(DEMO), gitPlugin("r1"));
});

test("a folder plugin no other host syncs has nothing to go back to", async () => {
  const network = new Network();
  const a = host(network, "a");
  a.local.localOnly.push("demo");
  a.engine.start();
  await a.engine.sync();
  assert.equal(a.engine.status().plugins[0]?.restore, null);
  await assert.rejects(a.engine.leaveFolder("demo"), /no other version/);
});

async function uninstalledOnA(delayMs: number) {
  const network = new Network();
  const a = host(network, "a", {}, delayMs);
  const b = host(network, "b");
  network.link("a", "b");
  a.local.set(DEMO, gitPlugin("r1"));
  a.engine.start();
  b.engine.start();
  await eventually(() => assert.deepEqual(b.local.values.get(DEMO), gitPlugin("r1")));
  await settled(a.engine, b.engine);
  a.local.set(DEMO, null);
  await a.engine.sync();
  const removalAt = () => a.engine.status().plugins.find((plugin) => plugin.id === "demo")?.removalAt ?? null;
  return { a, b, removalAt };
}

test("an uninstall reaches the other host by itself once its delay is over", async () => {
  const { b, removalAt } = await uninstalledOnA(150);
  assert.ok(removalAt());
  assert.ok(b.local.values.has(DEMO));
  await eventually(() => assert.equal(b.local.values.has(DEMO), false));
  assert.equal(removalAt(), null);
});

test("a waiting uninstall can be sent at once or taken back", async () => {
  const sent = await uninstalledOnA(60_000);
  await sent.a.engine.resolveRemoval("demo", "send");
  await eventually(() => assert.equal(sent.b.local.values.has(DEMO), false));

  const undone = await uninstalledOnA(60_000);
  await undone.a.engine.resolveRemoval("demo", "undo");
  await eventually(() => assert.deepEqual(undone.a.local.values.get(DEMO), gitPlugin("r1")));
  assert.equal(undone.removalAt(), null);
  assert.ok(undone.b.local.values.has(DEMO));
  await assert.rejects(undone.a.engine.resolveRemoval("demo", "send"), /no longer waiting/);
});

test("turning a plugin off while its uninstall waits removes it only here", async () => {
  const { a, b, removalAt } = await uninstalledOnA(150);
  a.engine.configure({ ...DEFAULT_CONFIG, excludePlugins: ["demo"] });
  await eventually(() => assert.equal(removalAt(), null));
  await new Promise((resolve) => setTimeout(resolve, 200));
  await settled(a.engine, b.engine);
  assert.equal(a.local.values.has(DEMO), false);
  assert.ok(b.local.values.has(DEMO));
});

test("an install that fails after the old source was removed is retried, not sent as an uninstall", async () => {
  const network = new Network();
  const a = host(network, "a");
  const b = host(network, "b");
  network.link("a", "b");
  a.local.set(DEMO, gitPlugin("r1"));
  a.engine.start();
  b.engine.start();
  await eventually(() => assert.deepEqual(b.local.values.get(DEMO), gitPlugin("r1")));
  await settled(a.engine, b.engine);
  b.local.failInstall = true;
  a.local.set(DEMO, registryPlugin("1.0.0"));
  await eventually(() => assert.deepEqual(b.local.values.get(DEMO), registryPlugin("1.0.0")));
  assert.equal(b.local.failInstall, false);
  assert.deepEqual(a.local.values.get(DEMO), registryPlugin("1.0.0"));
});

test("settings another plugin version completes or trims are saved once, not over and over", async () => {
  const network = new Network();
  const a = host(network, "a");
  const newer = host(network, "newer");
  const older = host(network, "older");
  network.link("a", "newer");
  network.link("a", "older");
  newer.local.schema = (values) => ({ agentTools: true, ...values });
  older.local.schema = (values) =>
    Object.fromEntries(Object.entries(values).filter(([name]) => name === "theme"));
  a.local.set(DEMO, gitPlugin("r1"));
  a.local.set(DEMO_SETTINGS, settings({ theme: "dark", size: 2 }));
  for (const { engine } of [a, newer, older]) engine.start();
  await eventually(() => {
    assert.deepEqual(
      newer.local.values.get(DEMO_SETTINGS),
      settings({ theme: "dark", size: 2, agentTools: true }),
    );
    assert.deepEqual(older.local.values.get(DEMO_SETTINGS), settings({ theme: "dark" }));
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const saves = (local: FakeLocal) => local.attempts.filter((key) => key === DEMO_SETTINGS).length;
  assert.deepEqual([saves(a.local), saves(newer.local), saves(older.local)], [0, 1, 1]);
  assert.deepEqual(a.replica.entry(DEMO_SETTINGS)?.value, settings({ theme: "dark", size: 2 }));

  a.local.set(DEMO_SETTINGS, settings({ theme: "light", size: 2 }));
  await eventually(() => {
    assert.deepEqual(
      newer.local.values.get(DEMO_SETTINGS),
      settings({ theme: "light", size: 2, agentTools: true }),
    );
    assert.deepEqual(older.local.values.get(DEMO_SETTINGS), settings({ theme: "light" }));
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual([saves(a.local), saves(newer.local), saves(older.local)], [0, 2, 2]);
});
