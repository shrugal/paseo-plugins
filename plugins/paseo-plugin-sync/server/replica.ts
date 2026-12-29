import { compareStamps, genesisStamp, HybridClock, type Stamp } from "./clock";
import {
  canonicalJson,
  excludedBy,
  hashValue,
  hostKey,
  hostOf,
  isObject,
  isRemoved,
  parseKey,
  pluginKey,
  REMOVED,
  type Entry,
  type JsonValue,
  type Scope,
} from "./entries";

export interface ReplicaState {
  version: 1;
  host: string;
  clock: { time: number; counter: number };
  initializedAt: number | null;
  entries: Record<string, Entry>;
  observed: Record<string, string>;
  /** Plugins uninstalled here whose removal has not been sent yet, with the time it will be. */
  removals?: Record<string, number>;
  /** Settings that were saved here but that the plugin stores differently, see `settle`. */
  settled?: Record<string, string>;
}

export type LocalSnapshot = ReadonlyMap<string, JsonValue>;
export type Digest = Record<string, Stamp>;

export function emptyState(host: string): ReplicaState {
  return { version: 1, host, clock: { time: 0, counter: 0 }, initializedAt: null, entries: {}, observed: {} };
}

export class Replica {
  readonly host: string;
  private readonly clock: HybridClock;
  private readonly entries: Map<string, Entry>;
  private readonly observed: Map<string, string>;
  private readonly removals: Map<string, number>;
  private readonly settled: Map<string, string>;
  private readonly now: () => number;
  private readonly removalDelayMs: number;
  private initializedAt: number | null;

  constructor(state: ReplicaState, now: () => number = Date.now, removalDelayMs = REMOVAL_DELAY_MS) {
    this.host = state.host;
    this.now = now;
    this.removalDelayMs = removalDelayMs;
    this.clock = new HybridClock(state.host, state.clock, now);
    this.entries = new Map(Object.entries(state.entries));
    this.observed = new Map(Object.entries(state.observed));
    this.removals = new Map(Object.entries(state.removals ?? {}));
    this.settled = new Map(Object.entries(state.settled ?? {}));
    this.initializedAt = state.initializedAt;
  }

  scan(local: LocalSnapshot, scope: Scope): Entry[] {
    const startedAt = this.initializedAt ?? this.now();
    const keys = new Set([...local.keys(), ...this.observed.keys()]);
    for (const key of this.entries.keys()) if (parseKey(key)?.type === "plugin") keys.add(key);
    const changed: Entry[] = [];
    for (const key of keys) {
      if (!scope.includes(key)) {
        this.removals.delete(key);
        this.observed.set(key, EXCLUDED);
        continue;
      }
      const value = localValue(key, local);
      if (!isRemoved(value)) this.removals.delete(key);
      if (value === undefined) {
        this.observed.delete(key);
        this.settled.delete(key);
        continue;
      }
      const hash = hashValue(value);
      const previous = this.previous(key);
      this.observed.set(key, hash);
      if (previous === hash) continue;
      const entry = this.entries.get(key);
      if (previous === undefined || previous === EXCLUDED) {
        if (
          previous === EXCLUDED &&
          entry &&
          !isRemoved(value) &&
          !this.syncedElsewhere(key) &&
          !sameProjection(scope, key, entry.value, value)
        ) {
          changed.push(this.put(key, this.clock.tick(), scope.publish(key, value, entry.value)));
          continue;
        }
        if (entry || isRemoved(value)) continue;
        changed.push(this.put(key, genesisStamp(this.host, startedAt), scope.publish(key, value, undefined)));
        continue;
      }
      if (entry && sameProjection(scope, key, entry.value, value)) continue;
      if (isRemoved(value) && this.delayRemoval(key)) {
        this.observed.set(key, previous);
        continue;
      }
      changed.push(this.put(key, this.clock.tick(), scope.publish(key, value, entry?.value)));
    }
    this.initializedAt = startedAt;
    return changed;
  }

  /** Tells other hosts what this one keeps out of sync, again once a day so they know it is still around. */
  announce(rules: readonly string[]): Entry | null {
    const key = hostKey(this.host);
    const current = this.entries.get(key);
    const value = { excluded: [...rules] };
    if (
      current &&
      canonicalJson(current.value) === canonicalJson(value) &&
      current.stamp.time > this.now() - HOST_REFRESH_MS
    )
      return null;
    return this.put(key, this.clock.tick(), value);
  }

  /** Whether another host that announced itself recently still syncs the key. */
  syncedElsewhere(key: string): boolean {
    const since = this.now() - HOST_MAX_AGE_MS;
    for (const [entryKey, entry] of this.entries) {
      const host = hostOf(entryKey);
      if (!host || host === this.host || entry.stamp.time < since) continue;
      if (!excludedBy(announcedRules(entry.value), key)) return true;
    }
    return false;
  }

  publishAll(local: LocalSnapshot, scope: Scope): Entry[] {
    const published: Entry[] = [];
    for (const [key, value] of local) {
      if (!scope.includes(key) || isRemoved(value)) continue;
      this.observed.set(key, hashValue(value));
      published.push(
        this.put(key, this.clock.tick(), scope.publish(key, value, this.entries.get(key)?.value)),
      );
    }
    return published;
  }

  receive(incoming: readonly Entry[]): Entry[] {
    const accepted: Entry[] = [];
    const since = this.now() - HOST_MAX_AGE_MS;
    for (const entry of incoming) {
      const host = hostOf(entry.key);
      if (!parseKey(entry.key) && !host) continue;
      if (host && entry.stamp.time < since) continue;
      this.clock.observe(entry.stamp);
      const current = this.entries.get(entry.key);
      if (current && compareStamps(entry.stamp, current.stamp) <= 0) continue;
      this.entries.set(entry.key, entry);
      // Newer than the uninstall that is still waiting, so it wins over it.
      if (this.removals.has(entry.key)) this.cancelRemoval(entry.key);
      accepted.push(entry);
    }
    return accepted;
  }

  /** Remembers a value this host just took on, so only a local change after it counts as one. */
  applied(key: string, value: JsonValue): void {
    this.observed.set(key, hashValue(value));
  }

  /** Plugins uninstalled here whose removal is still to be sent, with the time it will be. */
  waitingRemovals(): ReadonlyMap<string, number> {
    return this.removals;
  }

  /** Lets the next scan send a removal that is still waiting. */
  confirmRemoval(key: string): void {
    if (this.removals.has(key)) this.removals.set(key, 0);
  }

  /** Forgets an uninstall that was not sent yet, so the plugin counts as missing here and is installed again. */
  cancelRemoval(key: string): void {
    if (this.removals.delete(key)) this.observed.set(key, REMOVED_HASH);
  }

  /**
   * Remembers what a plugin stored for an entry's settings. Its schema can add defaults or drop fields it does not
   * know. That is neither a change to send on nor a reason to save the same entry again.
   */
  settle(entry: Entry, stored: JsonValue, scope: Scope): void {
    this.applied(entry.key, stored);
    if (sameProjection(scope, entry.key, entry.value, stored)) this.settled.delete(entry.key);
    else this.settled.set(entry.key, settledId(scope, entry, stored));
  }

  pending(local: LocalSnapshot, scope: Scope): Entry[] {
    const pending: Entry[] = [];
    for (const entry of this.entries.values()) {
      const parsed = parseKey(entry.key);
      if (!parsed || !scope.includes(entry.key) || this.removals.has(entry.key)) continue;
      if (parsed.type === "settings") {
        const plugin = local.get(pluginKey(parsed.pluginId));
        if (plugin === undefined || isRemoved(plugin) || isRemoved(entry.value)) continue;
      }
      const value = localValue(entry.key, local);
      if (value !== undefined) {
        if (sameProjection(scope, entry.key, entry.value, value)) continue;
        if (this.settled.get(entry.key) === settledId(scope, entry, value)) continue;
      }
      pending.push(entry);
    }
    return pending.sort((a, b) => rank(a.key) - rank(b.key) || a.key.localeCompare(b.key));
  }

  digest(): Digest {
    return Object.fromEntries([...this.entries].map(([key, entry]) => [key, entry.stamp]));
  }

  newerThan(digest: Digest): Entry[] {
    return [...this.entries.values()].filter((entry) => {
      const known = digest[entry.key];
      return !known || compareStamps(entry.stamp, known) > 0;
    });
  }

  prune(maxAgeMs: number): void {
    const cutoff = this.now() - maxAgeMs;
    const hostCutoff = this.now() - HOST_MAX_AGE_MS;
    for (const [key, entry] of this.entries) {
      if (isRemoved(entry.value) && entry.stamp.time >= 0 && entry.stamp.time < cutoff)
        this.entries.delete(key);
      else if (hostOf(key) && entry.stamp.time < hostCutoff) this.entries.delete(key);
    }
  }

  entry(key: string): Entry | undefined {
    return this.entries.get(key);
  }

  all(): Entry[] {
    return [...this.entries.values()];
  }

  state(): ReplicaState {
    return {
      version: 1,
      host: this.host,
      clock: this.clock.last(),
      initializedAt: this.initializedAt,
      entries: Object.fromEntries(this.entries),
      observed: Object.fromEntries(this.observed),
      removals: Object.fromEntries(this.removals),
      settled: Object.fromEntries(this.settled),
    };
  }

  private previous(key: string): string | undefined {
    const seen = this.observed.get(key);
    if (seen !== undefined || this.initializedAt === null) return seen;
    return parseKey(key)?.type === "plugin" ? REMOVED_HASH : undefined;
  }

  /** Whether an uninstall still has to wait, which leaves time to install the plugin from another source. */
  private delayRemoval(key: string): boolean {
    const sendAt = this.removals.get(key) ?? this.now() + this.removalDelayMs;
    if (sendAt <= this.now()) {
      this.removals.delete(key);
      return false;
    }
    this.removals.set(key, sendAt);
    return true;
  }

  private put(key: string, stamp: Stamp, value: JsonValue): Entry {
    const entry = { key, stamp, value };
    this.entries.set(key, entry);
    return entry;
  }
}

const EXCLUDED = "excluded";
const REMOVAL_DELAY_MS = 60_000;
const HOST_REFRESH_MS = 86_400_000;
const HOST_MAX_AGE_MS = 30 * 86_400_000;

function announcedRules(value: JsonValue): string[] {
  const excluded = isObject(value) ? value.excluded : undefined;
  return Array.isArray(excluded) ? excluded.filter((rule): rule is string => typeof rule === "string") : [];
}
const REMOVED_HASH = hashValue(REMOVED);

function localValue(key: string, local: LocalSnapshot): JsonValue | undefined {
  const value = local.get(key);
  if (value !== undefined) return value;
  return parseKey(key)?.type === "plugin" ? REMOVED : undefined;
}

function settledId(scope: Scope, entry: Entry, stored: JsonValue): string {
  return `${hashValue(scope.project(entry.key, entry.value))}:${hashValue(stored)}`;
}

function sameProjection(scope: Scope, key: string, a: JsonValue, b: JsonValue): boolean {
  return hashValue(scope.project(key, a)) === hashValue(scope.project(key, b));
}

function rank(key: string): number {
  return parseKey(key)?.type === "plugin" ? 0 : 1;
}
