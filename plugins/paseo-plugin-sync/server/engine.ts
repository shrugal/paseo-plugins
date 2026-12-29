import {
  PLUGIN_ID,
  type Activity,
  type HostStatus,
  type LinkStatus,
  type Peer,
  type PluginStatus,
  type SyncStatus,
} from "../shared/contract";
import { syncSettings, type SyncConfig } from "../shared/settings";
import {
  isObject,
  isRemoved,
  parseKey,
  pluginKey,
  REMOVED,
  Scope,
  type Entry,
  type JsonValue,
} from "./entries";
import type {
  HostChanges,
  HostInfo,
  LocalPort,
  LocalView,
  PeerConnection,
  PeerTransport,
  StatePort,
} from "./ports";
import { cleanMessage, describeFailure, retryDelay, type FailureKind } from "./failures";
import type { Digest, Replica } from "./replica";

const RESCAN_MS = 5 * 60_000;
const RELINK_MS = 15_000;
const RETRY_MS = 10_000;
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
  retryMs?: number;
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
  kind: FailureKind;
  store: string | null;
  attempts: number;
}

export class SyncEngine {
  private readonly self: Peer;
  private readonly replica: Replica;
  private readonly local: LocalPort;
  private readonly transport: PeerTransport | null;
  private readonly store: StatePort;
  private readonly now: () => number;
  private readonly debounceMs: number;
  private readonly retryMs: number;
  private readonly links = new Map<string, Link>();
  private readonly subscribers = new Set<Subscriber>();
  private readonly inbound = new Map<string, { peer: Peer; lastSync: number }>();
  private readonly failures = new Map<string, Failure>();
  private readonly statusListeners = new Set<(status: SyncStatus) => void>();
  private readonly activity: Activity[] = [];
  private config: SyncConfig;
  private view: LocalView | null = null;
  private applying: Entry | null = null;
  private hosts: HostInfo[] = [];
  private queue: Promise<void> = Promise.resolve();
  private pendingCycle: ReturnType<typeof setTimeout> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private removal: ReturnType<typeof setTimeout> | null = null;
  private timers: ReturnType<typeof setInterval>[] = [];
  private stopWatching: (() => void) | null = null;
  private stopWatchingHosts: (() => void) | null = null;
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
    this.retryMs = options.retryMs ?? RETRY_MS;
  }

  start(): void {
    this.stopWatching = this.local.watch(() => this.schedule());
    this.stopWatchingHosts = this.transport?.watchHosts((hosts) => this.updateHosts(hosts)) ?? null;
    this.timers.push(
      setInterval(() => {
        this.schedule();
        void this.refreshHosts();
      }, RESCAN_MS),
    );
    this.timers.push(setInterval(() => this.updateHosts(this.hosts), RELINK_MS));
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.stopWatching?.();
    this.stopWatchingHosts?.();
    for (const timer of this.timers) clearInterval(timer);
    if (this.pendingCycle) clearTimeout(this.pendingCycle);
    if (this.retry) clearTimeout(this.retry);
    if (this.removal) clearTimeout(this.removal);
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

  /** Runs an installed plugin from a local folder. That keeps it out of sync, and other hosts keep theirs. */
  async useFolder(pluginId: string, folder: string): Promise<void> {
    await this.enqueue(async () => {
      await this.local.useFolder(pluginId, folder);
      const view = await this.snapshot();
      const source = view.sources.get(pluginId)?.label ?? folder;
      this.note(`${view.names.get(pluginId) ?? pluginId} now runs from ${source}`, "good");
    }, "Could not switch to the folder");
    this.schedule(0);
  }

  /** Goes back from a local folder to the version from before it, or else to the one the other hosts sync. */
  async leaveFolder(pluginId: string): Promise<void> {
    await this.enqueue(async () => {
      const before = await this.snapshot();
      if (!this.restoreTarget(pluginId, before)) {
        throw new Error("There is no other version of this plugin to go back to");
      }
      if (!(await this.local.usePrevious(pluginId))) await this.reinstall(pluginId);
      const view = await this.snapshot();
      const source = view.sources.get(pluginId)?.label ?? "its synced version";
      this.note(`${view.names.get(pluginId) ?? pluginId} now runs from ${source}`, "good");
    }, "Could not leave the folder");
    this.schedule(0);
  }

  /** Sends an uninstall that is still waiting at once, or takes it back and installs the plugin again. */
  async resolveRemoval(pluginId: string, action: "send" | "undo"): Promise<void> {
    await this.enqueue(async () => {
      const key = pluginKey(pluginId);
      if (!this.replica.waitingRemovals().has(key)) throw new Error("This uninstall is no longer waiting");
      if (action === "send") this.replica.confirmRemoval(key);
      else this.replica.cancelRemoval(key);
      this.store.save(this.replica.state());
    });
    this.schedule(0);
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
    const registered = new Set<string>();
    const hosts: HostStatus[] = this.hosts.map((host) => {
      if (host.serverId) registered.add(host.serverId);
      return {
        registrationId: host.registrationId,
        serverId: host.serverId,
        label: host.label,
        target: host.target,
        enabled: host.enabled,
        connection: host.status,
        error: host.error,
        lastOnlineAt: host.lastOnlineAt,
        selected: host.serverId ? this.wants(host.serverId) : this.config.peers === "all",
        sync: host.serverId ? this.linkState(host.serverId) : null,
        linkedFromThere: host.serverId ? this.inbound.has(host.serverId) : false,
      };
    });
    const others = [...this.inbound.values()]
      .filter(({ peer }) => !registered.has(peer.serverId))
      .sort((a, b) => a.peer.label.localeCompare(b.peer.label));
    for (const { peer } of others) {
      const sync = this.linkState(peer.serverId);
      hosts.push({
        registrationId: null,
        serverId: peer.serverId,
        label: peer.label,
        target: null,
        enabled: true,
        connection: sync?.status === "online" ? "online" : "offline",
        error: null,
        lastOnlineAt: null,
        selected: true,
        sync,
        linkedFromThere: true,
      });
    }
    return {
      state: this.config.enabled ? "running" : "off",
      error: null,
      self: this.self,
      canManageHosts: this.transport !== null,
      hosts,
      plugins: this.pluginStatuses(),
      activity: [...this.activity].reverse(),
    };
  }

  private linkState(serverId: string): LinkStatus | null {
    const link = this.links.get(serverId);
    const inbound = this.inbound.get(serverId);
    const inboundOnline = [...this.subscribers].some((subscriber) => subscriber.peer.serverId === serverId);
    if (link?.status === "online" || (link && !inboundOnline)) {
      return { status: link.status, detail: link.detail, lastSync: latest(link.lastSync, inbound?.lastSync) };
    }
    if (!inbound) return null;
    return {
      status: inboundOnline ? "online" : "offline",
      detail: null,
      lastSync: latest(link?.lastSync, inbound.lastSync),
    };
  }

  async addHost(input: { connection: string; label?: string }): Promise<string> {
    const registrationId = await this.requireTransport().addHost(input);
    this.note(`Added host ${input.label || input.connection.slice(0, 60)}`, "good");
    await this.refreshHosts();
    return registrationId;
  }

  async updateHost(registrationId: string, changes: HostChanges): Promise<void> {
    await this.requireTransport().updateHost(registrationId, changes);
    await this.refreshHosts();
  }

  async removeHost(registrationId: string): Promise<void> {
    const host = this.hosts.find((candidate) => candidate.registrationId === registrationId);
    await this.requireTransport().removeHost(registrationId);
    this.note(`Removed host ${host?.label ?? registrationId}`, "warn");
    await this.refreshHosts();
  }

  pairingLink(): Promise<{ url: string; relayEnabled: boolean }> {
    return this.requireTransport().pairingLink();
  }

  private enqueue<T>(task: () => Promise<T>, failed = "Sync failed"): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.then(
      () => undefined,
      (error: unknown) => this.note(`${failed}: ${message(error)}`, "bad"),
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
      const announced = this.replica.announce(scope.rules());
      if (announced) this.broadcast([announced], null);
      const waiting = new Set(this.replica.waitingRemovals().keys());
      const changed = this.replica.scan(view.values, scope);
      this.noteRemovals(waiting);
      if (changed.length > 0) {
        this.note(`Sent ${describe(changed, view)}`, "info");
        this.broadcast(changed, null);
      }
      const pending = this.replica.pending(view.values, scope).filter((entry) => this.due(entry));
      const plugins = pending.filter((entry) => parseKey(entry.key)?.type === "plugin");
      const batch = plugins.length > 0 ? plugins : pending;
      if (batch.length === 0) break;
      let applied = 0;
      let storeDown: Failure | null = null;
      let skipped = 0;
      for (const entry of batch) {
        if (storeDown && usesStore(entry)) {
          this.failures.set(entry.key, { ...storeDown, stamp: stampId(entry) });
          skipped += 1;
          continue;
        }
        this.applying = entry;
        this.emitStatus();
        try {
          await this.local.apply(entry, view, scope);
          if (parseKey(entry.key)?.type === "settings") {
            this.replica.applied(entry.key, scope.apply(entry.key, entry.value, view.values.get(entry.key)));
          }
          this.failures.delete(entry.key);
          applied += 1;
          this.note(`Applied ${describe([entry], view)}`, "good");
        } catch (error) {
          await this.keepUnfinished(entry, view);
          const failure = this.fail(entry, error);
          if (failure.store) storeDown = failure;
        } finally {
          this.applying = null;
        }
      }
      if (storeDown) {
        const waiting = skipped > 0 ? ` ${skipped + 1} plugins wait for it.` : "";
        const seconds = Math.max(1, Math.round((storeDown.until - this.now()) / 1000));
        this.note(`${storeDown.reason}.${waiting} Next try in ${seconds} s.`, "warn");
      }
      this.armRetry();
      if (applied === 0) break;
    }
    this.armRemoval();
    this.replica.prune(TOMBSTONE_MS);
    this.store.save(this.replica.state());
    this.emitStatus();
  }

  private async snapshot(): Promise<LocalView> {
    this.view = await this.local.snapshot();
    return this.view;
  }

  private noteRemovals(known: ReadonlySet<string>): void {
    for (const [key, sendAt] of this.replica.waitingRemovals()) {
      if (known.has(key)) continue;
      const seconds = Math.max(1, Math.round((sendAt - this.now()) / 1000));
      this.note(
        `${parseKey(key)?.pluginId} was uninstalled. The other hosts follow in ${seconds} s.`,
        "warn",
      );
    }
  }

  private armRemoval(): void {
    if (this.removal) clearTimeout(this.removal);
    this.removal = null;
    const next = Math.min(...this.replica.waitingRemovals().values());
    if (this.stopped || !Number.isFinite(next)) return;
    this.removal = setTimeout(
      () => {
        this.removal = null;
        this.schedule(0);
      },
      Math.max(0, next - this.now()),
    );
  }

  /** A new source replaces the installed plugin. If only the removal worked, that is no uninstall to send on. */
  private async keepUnfinished(entry: Entry, before: LocalView): Promise<void> {
    const parsed = parseKey(entry.key);
    if (parsed?.type !== "plugin" || isRemoved(entry.value)) return;
    if (!before.installed.includes(parsed.pluginId)) return;
    const after = await this.local.snapshot().catch(() => null);
    if (after && !after.installed.includes(parsed.pluginId)) this.replica.applied(entry.key, REMOVED);
  }

  private async reinstall(pluginId: string): Promise<void> {
    const synced = this.replica.entry(pluginKey(pluginId));
    if (!synced || isRemoved(synced.value)) throw new Error("No linked host syncs a version of this plugin");
    const scope = this.scope(null);
    await this.local.reinstall(pluginId, synced.value, (key, stored) => {
      const shared = this.replica.entry(key)?.value;
      // Settings from another version would keep the shared ones from being saved.
      return (
        !scope.includes(key) || !isObject(shared) || !isObject(stored) || shared.version === stored.version
      );
    });
  }

  private restoreTarget(pluginId: string, view: LocalView): PluginStatus["restore"] {
    if (!view.localOnly.includes(pluginId)) return null;
    const hasPrevious = view.sources.get(pluginId)?.hasPrevious ?? false;
    const synced = this.replica.entry(pluginKey(pluginId));
    if (!synced || !this.scope(null).includes(pluginKey(pluginId))) return hasPrevious ? "previous" : null;
    if (isRemoved(synced.value)) return null;
    // Plugin sync cannot uninstall and reinstall itself.
    return hasPrevious || pluginId !== PLUGIN_ID ? "synced" : null;
  }

  /** What this host syncs. Without a view, also counts plugins that run from a local folder now. */
  private scope(view: LocalView | null): Scope {
    const plugins = this.config.syncSelf
      ? this.config.excludePlugins
      : [...this.config.excludePlugins, PLUGIN_ID];
    const settings = [...this.config.excludeSettings, `${PLUGIN_ID}/${syncSettings.id}`];
    return new Scope({ plugins, settings }, view?.localOnly);
  }

  private receive(entries: Entry[], from: Peer): number {
    const accepted = this.replica.receive(entries);
    if (accepted.length === 0) return 0;
    const shown = accepted.filter((entry) => parseKey(entry.key));
    if (shown.length > 0) this.note(`Got ${describe(shown, this.view)} from ${from.label}`, "info");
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
    try {
      this.updateHosts(await this.transport.hosts());
    } catch {
      return;
    }
  }

  /** Links to the hosts that should sync and drops the others. Links that failed are tried again. */
  private updateHosts(hosts: HostInfo[]): void {
    if (this.stopped) return;
    this.hosts = hosts;
    const wanted = new Map<string, HostInfo>();
    for (const host of hosts) {
      if (host.serverId && host.enabled && this.config.enabled && this.wants(host.serverId)) {
        wanted.set(host.serverId, host);
      }
    }
    for (const [serverId, link] of this.links) {
      if (wanted.has(serverId)) continue;
      this.links.delete(serverId);
      void link.connection?.close().catch(() => undefined);
    }
    for (const [serverId, host] of wanted) {
      const link = this.links.get(serverId) ?? {
        serverId,
        label: host.label,
        status: "offline" as const,
        detail: null,
        lastSync: null,
        connection: null,
      };
      link.label = host.label;
      this.links.set(serverId, link);
      if (link.status === "online" || link.status === "connecting") continue;
      if (host.status !== "online") {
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
        void current.close().catch(() => undefined);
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

  private requireTransport(): PeerTransport {
    if (!this.transport) throw new Error("This Paseo version cannot link hosts");
    return this.transport;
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

  private fail(entry: Entry, error: unknown): Failure {
    const info = describeFailure(error);
    const previous = this.failures.get(entry.key);
    const stamp = stampId(entry);
    const attempts = previous?.stamp === stamp && previous.kind === info.kind ? previous.attempts + 1 : 1;
    const failure: Failure = {
      stamp,
      kind: info.kind,
      reason: info.reason,
      store: info.store,
      attempts,
      until: this.now() + retryDelay(info.kind, attempts, this.retryMs),
    };
    this.failures.set(entry.key, failure);
    if (!info.store && previous?.reason !== info.reason) {
      const waiting = info.kind !== "error";
      this.note(
        `${waiting ? "Waiting" : "Could not apply"}: ${describe([entry], this.view)}: ${info.reason}`,
        waiting ? "warn" : "bad",
      );
    }
    return failure;
  }

  private armRetry(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    if (this.stopped) return;
    let next: number | null = null;
    for (const failure of this.failures.values()) {
      if (failure.kind === "waiting") continue;
      next = next === null ? failure.until : Math.min(next, failure.until);
    }
    if (next === null) return;
    this.retry = setTimeout(
      () => {
        this.retry = null;
        this.schedule(0);
      },
      Math.max(0, next - this.now()),
    );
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
          return {
            id: settingsId,
            excluded: !scope.includes(key),
            fields: [...scope.excludedFields(key)],
            allFields: fieldNames(view.values.get(key), this.replica.entry(key)?.value),
          };
        });
        return {
          id,
          name: view.names.get(id) ?? null,
          installed,
          mode,
          source: view.sources.get(id)?.label ?? null,
          folder: view.sources.get(id)?.folder ?? null,
          restore: this.restoreTarget(id, view),
          removalAt: this.config.enabled ? (this.replica.waitingRemovals().get(pluginKey(id)) ?? null) : null,
          allSettingsExcluded: scope.keepsAllSettings(id),
          settings,
          note: this.pluginNote(id, installed, mode),
        };
      });
  }

  private pluginNote(id: string, installed: boolean, mode: PluginStatus["mode"]): PluginStatus["note"] {
    const applying = this.applying;
    if (applying && parseKey(applying.key)?.pluginId === id) {
      return { text: applyingText(applying, installed), tone: "busy", retryAt: null };
    }
    for (const [key, failure] of this.failures) {
      if (parseKey(key)?.pluginId !== id) continue;
      return {
        text: failure.reason,
        tone: failure.kind === "error" ? "error" : "waiting",
        retryAt: failure.kind === "waiting" ? null : failure.until,
      };
    }
    if (mode === "synced" && !installed)
      return { text: "Not installed here yet", tone: "waiting", retryAt: null };
    return null;
  }
}

function usesStore(entry: Entry): boolean {
  const value = entry.value;
  return (
    parseKey(entry.key)?.type === "plugin" &&
    isObject(value) &&
    isObject(value.source) &&
    !!value.source.registry
  );
}

function applyingText(entry: Entry, installed: boolean): string {
  if (parseKey(entry.key)?.type === "settings") return "Saving settings…";
  if (isRemoved(entry.value)) return "Removing…";
  return installed ? "Updating…" : "Installing…";
}

function latest(a: number | null | undefined, b: number | null | undefined): number | null {
  return Math.max(a ?? 0, b ?? 0) || null;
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
  return cleanMessage(error);
}

function fieldNames(...values: (JsonValue | undefined)[]): string[] {
  const names = new Set<string>();
  for (const value of values) {
    if (isObject(value) && isObject(value.values))
      for (const name of Object.keys(value.values)) names.add(name);
  }
  return [...names].sort();
}
