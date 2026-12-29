import { dirname, join } from "node:path";
import type { PluginSettings } from "@getpaseo/plugin/server";
import type { Peer, SyncStatus } from "../shared/contract";
import { DEFAULT_CONFIG, syncSettings, type SyncConfig } from "../shared/settings";
import { connectLocal, DaemonPeerTransport, loadClientLibrary, type DaemonClientLike } from "./daemon";
import { SyncEngine } from "./engine";
import type { Entry } from "./entries";
import { DaemonLocal } from "./local";
import type { HostChanges, PeerTransport } from "./ports";
import { Replica, type Digest } from "./replica";
import { loadState, StateFile } from "./store";

type Settings = PluginSettings<typeof syncSettings.schema>;

const BOOT_RETRY_MS = 1000;
const BOOT_RETRY_MAX_MS = 30_000;

export interface RuntimeOptions {
  settings: Settings;
  self: Peer;
  /** This plugin's data directory, `<PASEO_HOME>/plugin-data/<pluginId>`. */
  dataDir: string;
  connect?: (home: string) => Promise<DaemonConnection>;
}

interface DaemonConnection {
  client: DaemonClientLike;
  transport: PeerTransport | null;
}

async function connectDaemon(home: string): Promise<DaemonConnection> {
  const library = loadClientLibrary();
  const client = await connectLocal(library, home);
  const linksHosts = client.getLastServerInfoMessage()?.features?.connectedHosts === true;
  return { client, transport: linksHosts ? new DaemonPeerTransport(library, client) : null };
}

export class SyncRuntime {
  private readonly settings: Settings;
  private readonly self: Peer;
  private readonly dataDir: string;
  private readonly openDaemon: (home: string) => Promise<DaemonConnection>;
  private readonly listeners = new Set<(status: SyncStatus) => void>();
  private engine: SyncEngine | null = null;
  private client: DaemonClientLike | null = null;
  private config: SyncConfig = DEFAULT_CONFIG;
  private failure: string | null = null;
  private stopSettings: (() => void) | null = null;
  private stopEngineStatus: (() => void) | null = null;
  private stopConnectionStatus: (() => void) | null = null;
  private lostConnection: string | null = null;
  private stopped = false;

  constructor(options: RuntimeOptions) {
    this.settings = options.settings;
    this.self = options.self;
    this.dataDir = options.dataDir;
    this.openDaemon = options.connect ?? connectDaemon;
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
    this.stopConnectionStatus?.();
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

  useFolder(pluginId: string, folder: string): Promise<void> {
    return this.ready().useFolder(pluginId, folder);
  }

  leaveFolder(pluginId: string): Promise<void> {
    return this.ready().leaveFolder(pluginId);
  }

  resolveRemoval(pluginId: string, action: "send" | "undo"): Promise<void> {
    return this.ready().resolveRemoval(pluginId, action);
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
    listener(
      this.engine
        ? this.withConnection(this.engine.status())
        : this.placeholder(this.failure ? "error" : "starting"),
    );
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
    const home = dirname(dirname(this.dataDir));
    const { client, transport } = await this.openDaemon(home);
    if (this.stopped) {
      await client.close().catch(() => undefined);
      return;
    }
    this.client = client;
    const stateFile = join(this.dataDir, "state.json");
    const engine = new SyncEngine({
      self: this.self,
      replica: new Replica(await loadState(stateFile, this.self.serverId)),
      local: new DaemonLocal(client, join(home, "plugin-settings"), join(this.dataDir, "sources.json")),
      transport,
      store: new StateFile(stateFile),
      config: this.config,
    });
    if (this.stopped) return;
    this.engine = engine;
    this.stopEngineStatus = engine.watchStatus((status) => this.publish(this.withConnection(status)));
    this.stopConnectionStatus = client.subscribeConnectionStatus((state) => this.connectionChanged(state));
    engine.start();
  }

  private connectionChanged(state: { status: string; reason?: string }): void {
    if (this.stopped || !this.engine) return;
    if (state.status === "disconnected") {
      this.lostConnection = `Lost the connection to Paseo on this host${state.reason ? ` (${state.reason})` : ""}. Reconnecting…`;
    } else if (state.status === "connected" && this.lostConnection) {
      this.lostConnection = null;
      void this.engine.sync().catch(() => undefined);
    } else {
      return;
    }
    this.publish(this.withConnection(this.engine.status()));
  }

  private withConnection(status: SyncStatus): SyncStatus {
    return this.lostConnection ? { ...status, state: "error", error: this.lostConnection } : status;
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
