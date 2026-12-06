import {
  PLUGIN_ID,
  type Activity,
  type Peer,
  type PeerStatus,
  type PluginStatus,
  type SyncStatus,
} from "../shared/contract";
import { syncSettings, type SyncConfig } from "../shared/settings";
import { isObject, isRemoved, parseKey, Scope, type Entry } from "./entries";
import type { HostInfo, LocalPort, LocalView, PeerConnection, PeerTransport, StatePort } from "./ports";
import { WaitingError } from "./ports";
import type { Digest, Replica } from "./replica";

const RESCAN_MS = 5 * 60_000;
const HOSTS_MS = 15_000;
const RETRY_MS = 60_000;
const DEBOUNCE_MS = 250;
const TOMBSTONE_MS = 90 * 86_400_000;
const ACTIVITY_LIMIT = 40;
const MAX_PASSES = 4;

export interface EngineOptions {
  self: Peer;
  replica: Replica;
  local: LocalPort;
  transport: PeerTransport | null;
  store: StatePort;
  config: SyncConfig;
  now?: () => number;
  debounceMs?: number;
}

interface Link {
  serverId: string;
  label: string;
  status: "online" | "connecting" | "offline" | "error";
  detail: string | null;
  lastSync: number | null;
  connection: PeerConnection | null;
}

interface Subscriber {
  peer: Peer;
  push(event: { entries: Entry[] }): Promise<void>;
}

interface Failure {
  stamp: string;
  until: number;
  reason: string;
}

export class SyncEngine {
  private readonly self: Peer;
  private readonly replica: Replica;
  private readonly local: LocalPort;
  private readonly transport: PeerTransport | null;
  private readonly store: StatePort;
  private readonly now: () => number;
  private readonly debounceMs: number;
  private readonly links = new Map<string, Link>();
  private readonly subscribers = new Set<Subscriber>();
  private readonly inbound = new Map<string, { peer: Peer; lastSync: number }>();
  private readonly failures = new Map<string, Failure>();
  private readonly statusListeners = new Set<(status: SyncStatus) => void>();
  private readonly activity: Activity[] = [];
  private config: SyncConfig;
  private view: LocalView | null = null;
  private hosts: HostInfo[] = [];
  private queue: Promise<void> = Promise.resolve();
  private pendingCycle: ReturnType<typeof setTimeout> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private timers: ReturnType<typeof setInterval>[] = [];
  private stopWatching: (() => void) | null = null;
  private stopped = false;

  constructor(options: EngineOptions) {
    this.self = options.self;
    this.replica = options.replica;
    this.local = options.local;
    this.transport = options.transport;
    this.store = options.store;
    this.config = options.config;
    this.now = options.now ?? Date.now;
    this.debounceMs = options.debounceMs ?? DEBOUNCE_MS;
  }

  start(): void {
    this.stopWatching = this.local.watch(() => this.schedule());
    this.timers.push(setInterval(() => this.schedule(), RESCAN_MS));
    this.timers.push(setInterval(() => void this.refreshHosts(), HOSTS_MS));
    this.schedule(0);
    void this.refreshHosts();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.stopWatching?.();
    for (const timer of this.timers) clearInterval(timer);
    if (this.pendingCycle) clearTimeout(this.pendingCycle);
    if (this.retry) clearTimeout(this.retry);
    await this.queue;
    await Promise.all(
      [...this.links.values()].map((link) => link.connection?.close().catch(() => undefined)),
    );
    this.links.clear();
    this.subscribers.clear();
    await this.store.flush();
  }

  configure(config: SyncConfig): void {
    const wasEnabled = this.config.enabled;
    this.config = config;
    if (wasEnabled && !config.enabled) {
      for (const link of this.links.values()) void link.connection?.close().catch(() => undefined);
      this.links.clear();
      this.note("Sync is off on this host", "warn");
    } else if (!wasEnabled && config.enabled) {
      this.note("Sync is on", "good");
    }
    this.schedule(0);
    void this.refreshHosts();
    this.emitStatus();
  }

  sync(): Promise<void> {
    return this.enqueue(() => this.cycle());
  }

  async syncNow(): Promise<void> {
    this.failures.clear();
    await this.sync();
    await this.refreshHosts();
    await Promise.all([...this.links.values()].map((link) => this.resync(link)));
  }

  publishAll(): Promise<number> {
    return this.enqueue(async () => {
      this.assertOn();
      const view = await this.snapshot();
      const published = this.replica.publishAll(view.values, this.scope(view));
      if (published.length > 0) {
        this.note(`Published this host's setup: ${published.length} items`, "good");
        this.broadcast(published, null);
        this.store.save(this.replica.state());
      }
      this.emitStatus();
      return published.length;
    });
  }

  exchange(input: { from: Peer; digest: Digest }): { digest: Digest; entries: Entry[] } {
    this.assertOn();
    this.touch(input.from);
    return { digest: this.replica.digest(), entries: this.replica.newerThan(input.digest) };
  }

  push(input: { from: Peer; entries: Entry[] }): { accepted: number } {
    this.assertOn();
    this.touch(input.from);
    return { accepted: this.receive(input.entries, input.from) };
  }

  feed(from: Peer, push: Subscriber["push"], signal: AbortSignal): void {
    this.assertOn();
    const subscriber = { peer: from, push };
    this.subscribers.add(subscriber);
    this.touch(from);
    signal.addEventListener(
      "abort",
      () => {
        this.subscribers.delete(subscriber);
        this.emitStatus();
      },
      { once: true },
    );
  }

  watchStatus(listener: (status: SyncStatus) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.status());
    return () => this.statusListeners.delete(listener);
  }

  status(): SyncStatus {
    const peers: PeerStatus[] = [...this.links.values()].map((link) => ({
      serverId: link.serverId,
      label: link.label,
      direction: "outgoing",
      status: link.status,
      detail: link.detail,
      lastSync: link.lastSync,
    }));
    for (const { peer, lastSync } of this.inbound.values()) {
      if (this.links.has(peer.serverId)) continue;
      const online = [...this.subscribers].some((subscriber) => subscriber.peer.serverId === peer.serverId);
      peers.push({
        serverId: peer.serverId,
        label: peer.label,
        direction: "incoming",
        status: online ? "online" : "offline",
        detail: null,
        lastSync,
      });
    }
    return {
      state: this.config.enabled ? "running" : "off",
      error: null,
      self: this.self,
      peers,
      hosts: this.hosts.map((host) => ({
        serverId: host.serverId,
        label: host.label,
        selected: this.wants(host.serverId),
      })),
      plugins: this.pluginStatuses(),
      activity: [...this.activity].reverse(),
    };
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.then(
      () => undefined,
      (error: unknown) => this.note(`Sync failed: ${message(error)}`, "bad"),
    );
    return run;
  }

  private schedule(delay = this.debounceMs): void {
    if (this.stopped) return;
    if (this.pendingCycle) clearTimeout(this.pendingCycle);
    this.pendingCycle = setTimeout(() => {
      this.pendingCycle = null;
      void this.sync().catch(() => undefined);
    }, delay);
  }

  private async cycle(): Promise<void> {
    if (!this.config.enabled || this.stopped) return;
    for (let pass = 0; pass < MAX_PASSES; pass += 1) {
      const view = await this.snapshot();
      const scope = this.scope(view);
      const changed = this.replica.scan(view.values, scope);
      if (changed.length > 0) {
        this.note(`Sent ${describe(changed, view)}`, "info");
        this.broadcast(changed, null);
      }
      const pending = this.replica.pending(view.values, scope).filter((entry) => this.due(entry));
      const plugins = pending.filter((entry) => parseKey(entry.key)?.type === "plugin");
      const batch = plugins.length > 0 ? plugins : pending;
      if (batch.length === 0) break;
      let applied = 0;
      for (const entry of batch) {
        try {
          await this.local.apply(entry, view, scope);
          this.failures.delete(entry.key);
          applied += 1;
          this.note(`Applied ${describe([entry], view)}`, "good");
        } catch (error) {
          this.fail(entry, error);
        }
      }
      if (applied === 0) break;
    }
    this.replica.prune(TOMBSTONE_MS);
    this.store.save(this.replica.state());
    this.emitStatus();
  }

  private async snapshot(): Promise<LocalView> {
    this.view = await this.local.snapshot();
    return this.view;
  }

  private scope(view: LocalView): Scope {
    const plugins = this.config.syncSelf
      ? this.config.excludePlugins
      : [...this.config.excludePlugins, PLUGIN_ID];
    const settings = [...this.config.excludeSettings, `${PLUGIN_ID}/${syncSettings.id}`];
    return new Scope({ plugins, settings }, view.localOnly);
  }

  private receive(entries: Entry[], from: Peer): number {
    const accepted = this.replica.receive(entries);
    if (accepted.length === 0) return 0;
    this.note(`Got ${describe(accepted, this.view)} from ${from.label}`, "info");
    this.broadcast(accepted, from.serverId);
    this.store.save(this.replica.state());
    this.schedule();
    return accepted.length;
  }

  private broadcast(entries: Entry[], origin: string | null): void {
    for (const link of this.links.values()) {
      const connection = link.connection;
      if (!connection || link.status !== "online" || link.serverId === origin) continue;
      connection
        .push({ from: this.self, entries })
        .then(() => {
          link.lastSync = this.now();
        })
        .catch((error: unknown) => this.drop(link, connection, error));
    }
    for (const subscriber of this.subscribers) {
      if (subscriber.peer.serverId === origin) continue;
      subscriber.push({ entries }).catch(() => this.subscribers.delete(subscriber));
    }
  }

  private async refreshHosts(): Promise<void> {
    if (!this.transport || this.stopped) return;
    let hosts: HostInfo[];
    try {
      hosts = await this.transport.hosts();
    } catch {
      return;
    }
    this.hosts = hosts;
    const wanted = new Map(
      hosts
        .filter((host) => this.config.enabled && this.wants(host.serverId))
        .map((host) => [host.serverId, host]),
    );
    for (const [serverId, link] of this.links) {
      if (wanted.has(serverId)) continue;
      this.links.delete(serverId);
      void link.connection?.close().catch(() => undefined);
    }
    for (const host of wanted.values()) {
      const link = this.links.get(host.serverId) ?? {
        serverId: host.serverId,
        label: host.label,
        status: "offline" as const,
        detail: null,
        lastSync: null,
        connection: null,
      };
      link.label = host.label;
      this.links.set(host.serverId, link);
      if (link.status === "online" || link.status === "connecting") continue;
      if (!host.online) {
        link.status = "offline";
        continue;
      }
      void this.connect(link);
    }
    this.emitStatus();
  }

  private async connect(link: Link): Promise<void> {
    if (!this.transport) return;
    link.status = "connecting";
    link.detail = null;
    this.emitStatus();
    let connection: PeerConnection | null = null;
    try {
      connection = await this.transport.connect(link.serverId);
      if (this.links.get(link.serverId) !== link || this.stopped) {
        await connection.close();
        return;
      }
      const current = connection;
      link.connection = current;
      void current.closed.then((reason) => {
        if (link.connection !== current) return;
        link.connection = null;
        link.status = "offline";
        link.detail = reason;
        this.emitStatus();
      });
      await current.feed(this.self, (entries) =>
        this.receive(entries, { serverId: link.serverId, label: link.label }),
      );
      await this.exchangeWith(link, current);
      if (link.connection !== current) return;
      link.status = "online";
      this.note(`Connected to ${link.label}`, "good");
    } catch (error) {
      if (connection && link.connection === connection) link.connection = null;
      await connection?.close().catch(() => undefined);
      link.status = "error";
      link.detail = message(error);
    }
    this.emitStatus();
  }

  private async resync(link: Link): Promise<void> {
    const connection = link.connection;
    if (!connection || link.status !== "online") return;
    try {
      await this.exchangeWith(link, connection);
    } catch (error) {
      this.drop(link, connection, error);
    }
  }

  private async exchangeWith(link: Link, connection: PeerConnection): Promise<void> {
    const peer = { serverId: link.serverId, label: link.label };
    const reply = await connection.exchange({ from: this.self, digest: this.replica.digest() });
    this.receive(reply.entries, peer);
    const missing = this.replica.newerThan(reply.digest);
    if (missing.length > 0) await connection.push({ from: this.self, entries: missing });
    link.lastSync = this.now();
  }

  private drop(link: Link, connection: PeerConnection, error: unknown): void {
    if (link.connection !== connection) return;
    link.connection = null;
    link.status = "error";
    link.detail = message(error);
    void connection.close().catch(() => undefined);
    this.emitStatus();
  }

  private wants(serverId: string): boolean {
    return this.config.peers === "all" || this.config.selectedPeers.includes(serverId);
  }

  private touch(peer: Peer): void {
    this.inbound.set(peer.serverId, { peer, lastSync: this.now() });
    this.emitStatus();
  }

  private assertOn(): void {
    if (!this.config.enabled) throw new Error(`Sync is off on ${this.self.label}`);
  }

  private due(entry: Entry): boolean {
    const failure = this.failures.get(entry.key);
    return !failure || failure.stamp !== stampId(entry) || failure.until <= this.now();
  }

  private fail(entry: Entry, error: unknown): void {
    const reason = message(error);
    const previous = this.failures.get(entry.key);
    this.failures.set(entry.key, { stamp: stampId(entry), until: this.now() + RETRY_MS, reason });
    if (previous?.reason !== reason) {
      const waiting = error instanceof WaitingError;
      this.note(
        `${waiting ? "Waiting" : "Could not apply"}: ${describe([entry], this.view)}: ${reason}`,
        waiting ? "warn" : "bad",
      );
    }
    if (!this.retry && !this.stopped) {
      this.retry = setTimeout(() => {
        this.retry = null;
        this.schedule(0);
      }, RETRY_MS);
    }
  }

  private note(text: string, tone: Activity["tone"]): void {
    this.activity.push({ time: this.now(), text, tone });
    if (this.activity.length > ACTIVITY_LIMIT) this.activity.splice(0, this.activity.length - ACTIVITY_LIMIT);
    this.emitStatus();
  }

  private emitStatus(): void {
    if (this.statusListeners.size === 0) return;
    const status = this.status();
    for (const listener of this.statusListeners) listener(status);
  }

  private pluginStatuses(): PluginStatus[] {
    const view = this.view;
    if (!view) return [];
    const scope = this.scope(view);
    const ids = new Set(view.installed);
    const groups = new Map<string, Set<string>>();
    const keys = [...view.values.keys(), ...this.replica.all().map((entry) => entry.key)];
    for (const key of keys) {
      const parsed = parseKey(key);
      if (!parsed) continue;
      if (parsed.type === "plugin") {
        const entry = this.replica.entry(key);
        if (entry && !isRemoved(entry.value)) ids.add(parsed.pluginId);
        continue;
      }
      groups.set(parsed.pluginId, (groups.get(parsed.pluginId) ?? new Set()).add(parsed.settingsId));
    }
    return [...ids]
      .sort((a, b) => (view.names.get(a) ?? a).localeCompare(view.names.get(b) ?? b))
      .map((id) => {
        const installed = view.installed.includes(id);
        const mode = view.localOnly.includes(id)
          ? ("local" as const)
          : scope.includes(`plugin/${id}`)
            ? ("synced" as const)
            : ("excluded" as const);
        const settings = [...(groups.get(id) ?? [])].sort().map((settingsId) => {
          const key = `settings/${id}/${settingsId}`;
          return { id: settingsId, excluded: !scope.includes(key), fields: [...scope.excludedFields(key)] };
        });
        return {
          id,
          name: view.names.get(id) ?? null,
          installed,
          mode,
          settings,
          waiting: this.waiting(id, installed, mode),
        };
      });
  }

  private waiting(id: string, installed: boolean, mode: PluginStatus["mode"]): string | null {
    for (const [key, failure] of this.failures) {
      const parsed = parseKey(key);
      if (parsed?.pluginId === id) return failure.reason;
    }
    if (mode === "synced" && !installed) return "Not installed here yet";
    return null;
  }
}

function stampId(entry: Entry): string {
  return `${entry.stamp.time}.${entry.stamp.counter}.${entry.stamp.host}`;
}

function describe(entries: readonly Entry[], view: LocalView | null): string {
  if (entries.length > 3) return `${entries.length} changes`;
  return entries
    .map((entry) => {
      const parsed = parseKey(entry.key);
      if (!parsed) return entry.key;
      const name = view?.names.get(parsed.pluginId) ?? parsed.pluginId;
      if (parsed.type === "settings") return `${name} settings (${parsed.settingsId})`;
      if (isRemoved(entry.value)) return `removal of ${name}`;
      const value = entry.value;
      const revision = isObject(value) && typeof value.revision === "string" ? value.revision : null;
      const enabled = isObject(value) ? value.enabled !== false : true;
      return `${name}${revision ? ` ${shortRevision(revision)}` : ""}${enabled ? "" : " (off)"}`;
    })
    .join(", ");
}

function shortRevision(revision: string): string {
  return /^[0-9a-f]{40}$/.test(revision) ? revision.slice(0, 8) : revision;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
