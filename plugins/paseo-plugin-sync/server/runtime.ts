import { join } from "node:path";
import type { PluginSettings } from "@getpaseo/plugin/server";
import type { Peer, SyncStatus } from "../shared/contract";
import { DEFAULT_CONFIG, syncSettings, type SyncConfig } from "../shared/settings";
import {
  connectLocal,
  DaemonPeerTransport,
  loadClientLibrary,
  paseoHome,
  type DaemonClientLike,
} from "./daemon";
import { SyncEngine } from "./engine";
import type { Entry } from "./entries";
import { DaemonLocal } from "./local";
import type { HostChanges } from "./ports";
import { Replica, type Digest } from "./replica";
import { loadState, StateFile } from "./store";

type Settings = PluginSettings<typeof syncSettings.schema>;

const BOOT_RETRY_MS = 1000;
const BOOT_RETRY_MAX_MS = 30_000;

export class SyncRuntime {
  private readonly settings: Settings;
  private readonly listeners = new Set<(status: SyncStatus) => void>();
  private engine: SyncEngine | null = null;
  private client: DaemonClientLike | null = null;
  private config: SyncConfig = DEFAULT_CONFIG;
  private failure: string | null = null;
  private stopSettings: (() => void) | null = null;
  private stopEngineStatus: (() => void) | null = null;
  private stopped = false;

  constructor(settings: Settings) {
    this.settings = settings;
  }

  start(): void {
    this.stopSettings = this.settings.subscribe((state) => {
      if (state.status !== "ready") return;
      this.config = state.values;
      this.engine?.configure(state.values);
    });
    void this.boot();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.stopSettings?.();
    this.stopEngineStatus?.();
    await this.engine?.stop();
    await this.client?.close().catch(() => undefined);
  }

  exchange(input: { from: Peer; digest: Digest }): { digest: Digest; entries: Entry[] } {
    return this.ready().exchange(input);
  }

  push(input: { from: Peer; entries: Entry[] }): { accepted: number } {
    return this.ready().push(input);
  }

  feed(from: Peer, push: (event: { entries: Entry[] }) => Promise<void>, signal: AbortSignal): void {
    this.ready().feed(from, push, signal);
  }

  publishAll(): Promise<number> {
    return this.ready().publishAll();
  }

  syncNow(): Promise<void> {
    return this.ready().syncNow();
  }

  addHost(input: { connection: string; label?: string }): Promise<string> {
    return this.ready().addHost(input);
  }

  updateHost(registrationId: string, changes: HostChanges): Promise<void> {
    return this.ready().updateHost(registrationId, changes);
  }

  removeHost(registrationId: string): Promise<void> {
    return this.ready().removeHost(registrationId);
  }

  pairingLink(): Promise<{ url: string; relayEnabled: boolean }> {
    return this.ready().pairingLink();
  }

  watchStatus(listener: (status: SyncStatus) => void): () => void {
    this.listeners.add(listener);
    listener(this.engine?.status() ?? this.placeholder(this.failure ? "error" : "starting"));
    return () => this.listeners.delete(listener);
  }

  private async boot(): Promise<void> {
    for (let delay = BOOT_RETRY_MS; !this.stopped; delay = Math.min(delay * 2, BOOT_RETRY_MAX_MS)) {
      try {
        await this.connect();
        this.failure = null;
        return;
      } catch (error) {
        await this.client?.close().catch(() => undefined);
        this.client = null;
        this.failure = error instanceof Error ? error.message : String(error);
        this.publish(this.placeholder("error"));
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  private async connect(): Promise<void> {
    const state = await this.settings.read();
    if (state.status === "ready") this.config = state.values;
    const home = paseoHome();
    const library = loadClientLibrary();
    const client = await connectLocal(library, home);
    this.client = client;
    if (this.stopped) return;
    const connectedHosts = client.getLastServerInfoMessage()?.features?.connectedHosts === true;
    const directory = await client.listHosts();
    const self = { serverId: directory.self.serverId, label: directory.self.label };
    const replica = new Replica(
      await loadState(join(home, "plugin-data", "plugin-sync", "state.json"), self.serverId),
    );
    const engine = new SyncEngine({
      self,
      replica,
      local: new DaemonLocal(client, join(home, "plugin-settings")),
      transport: connectedHosts ? new DaemonPeerTransport(library, client) : null,
      store: new StateFile(join(home, "plugin-data", "plugin-sync", "state.json")),
      config: this.config,
    });
    if (this.stopped) return;
    this.engine = engine;
    this.stopEngineStatus = engine.watchStatus((status) => this.publish(status));
    engine.start();
  }

  private ready(): SyncEngine {
    if (this.engine) return this.engine;
    throw new Error(
      this.failure ? `Plugin sync failed to start: ${this.failure}` : "Plugin sync is starting",
    );
  }

  private publish(status: SyncStatus): void {
    for (const listener of this.listeners) listener(status);
  }

  private placeholder(state: "starting" | "error"): SyncStatus {
    return {
      state,
      error: this.failure,
      self: null,
      canManageHosts: false,
      hosts: [],
      plugins: [],
      activity: [],
    };
  }
}
