import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { exchangeRpc, feedSubscription, PLUGIN_ID, pushRpc, type Peer } from "../shared/contract";
import type { Entry } from "./entries";
import type { UpdateSelection } from "./plan";
import type { HostChanges, HostInfo, PeerConnection, PeerTransport } from "./ports";
import type { Digest } from "./replica";
import type { ListedPlugin } from "./snapshot";

export interface RawMessage {
  type: string;
  payload?: unknown;
}

export interface OwnedSubscriptionLike {
  readonly ready: Promise<unknown>;
  subscribe(observer: {
    snapshot(value: unknown): void;
    update(message: RawMessage): void;
    error?(error: unknown): void;
  }): () => void;
  release(): Promise<void>;
}

export interface UpdatePreview {
  id: string;
  outcome: string;
  proposal?: unknown;
  error?: string;
}

export interface HostSummary {
  registrationId: string;
  serverId: string | null;
  label: string | null;
  enabled: boolean;
  status: HostInfo["status"];
  targetDescription: string;
  lastOnlineAt: string | null;
  error: { code: string; message: string } | null;
}

export interface HostDirectory {
  self: Peer;
  hosts: HostSummary[];
}

export interface DaemonClientLike {
  connect(): Promise<void>;
  close(): Promise<void>;
  getLastServerInfoMessage(): { serverId?: string; features?: Record<string, unknown> } | null;
  subscribeConnectionStatus(listener: (state: { status: string; reason?: string }) => void): () => void;
  subscribeRawMessages(handler: (message: RawMessage) => void): () => void;
  observeEvents(events: string[]): OwnedSubscriptionLike;
  listPlugins(): Promise<(ListedPlugin & { name?: string })[]>;
  installPluginSource(input: { source: string; id?: string; ref?: string }): Promise<unknown>;
  previewPluginUpdates(input: { pluginId: string; target?: UpdateSelection }): Promise<UpdatePreview[]>;
  applyPluginUpdates(proposals: unknown[]): Promise<{ id: string; outcome: string; error?: string }[]>;
  removePlugin(pluginId: string): Promise<void>;
  enablePlugin(pluginId: string): Promise<unknown>;
  disablePlugin(pluginId: string): Promise<unknown>;
  invokePluginRpc(pluginId: string, method: string, input: unknown): Promise<unknown>;
  observePluginRpc(pluginId: string, method: string, input: unknown): OwnedSubscriptionLike;
  listHosts(): Promise<HostDirectory>;
  addHost(input: { connection: string; label?: string }): Promise<HostSummary>;
  updateHost(registrationId: string, patch: HostChanges): Promise<HostSummary>;
  removeHost(registrationId: string): Promise<void>;
  getDaemonPairingOffer(): Promise<{ url: string; relayEnabled: boolean }>;
  openHostRoute(serverId: string, scopeId: string): Promise<string>;
}

interface ClientConfig {
  url?: string;
  clientId: string;
  clientType: "cli";
  localCredential?: () => Promise<string | undefined>;
  transportFactory?: unknown;
  reconnect: { enabled: boolean };
}

interface ClientLibrary {
  createHostClient(connection: string, config: ClientConfig): DaemonClientLike;
  createHostChannelTransport(
    origin: DaemonClientLike,
    serverId: string,
    scopeId: string,
    routeId: string,
  ): unknown;
  DaemonClient: new (config: ClientConfig) => DaemonClientLike;
}

export function paseoHome(): string {
  const configured = process.env.PASEO_HOME;
  if (!configured) return join(homedir(), ".paseo");
  if (configured === "~") return homedir();
  return resolve(configured.startsWith("~/") ? join(homedir(), configured.slice(2)) : configured);
}

export function loadClientLibrary(): ClientLibrary {
  const load = require as (id: string) => unknown;
  const node = load(["@getpaseo/client", "node"].join("/")) as Pick<
    ClientLibrary,
    "createHostClient" | "createHostChannelTransport"
  >;
  const internal = load(["@getpaseo/client", "internal", "daemon-client"].join("/")) as Pick<
    ClientLibrary,
    "DaemonClient"
  >;
  return {
    createHostClient: node.createHostClient,
    createHostChannelTransport: node.createHostChannelTransport,
    DaemonClient: internal.DaemonClient,
  };
}

export function listenTarget(listen: string): string {
  const value = listen.trim();
  if (value.startsWith("tcp://")) return value.slice("tcp://".length);
  if (value.startsWith("/")) return `unix://${value}`;
  if (/^\d+$/.test(value)) return `localhost:${value}`;
  return value;
}

export async function connectLocal(library: ClientLibrary, home: string): Promise<DaemonClientLike> {
  const state = JSON.parse(await readFile(join(home, "paseo.pid"), "utf8")) as { listen?: unknown };
  if (typeof state.listen !== "string") throw new Error("The Paseo daemon publishes no local address");
  const client = library.createHostClient(listenTarget(state.listen), {
    clientId: `plugin-sync-${randomUUID()}`,
    clientType: "cli",
    localCredential: async () => (await readFile(join(home, "local-credential"), "utf8")).trim(),
    reconnect: { enabled: true },
  });
  await client.connect();
  return client;
}

export class DaemonPeerTransport implements PeerTransport {
  private readonly library: ClientLibrary;
  private readonly local: DaemonClientLike;

  constructor(library: ClientLibrary, local: DaemonClientLike) {
    this.library = library;
    this.local = local;
  }

  async hosts(): Promise<HostInfo[]> {
    const directory = await this.local.listHosts();
    return directory.hosts.map((host) => ({
      registrationId: host.registrationId,
      serverId: host.serverId,
      label: host.label ?? host.targetDescription,
      target: host.targetDescription,
      enabled: host.enabled,
      status: host.status,
      error: host.error?.message ?? null,
      lastOnlineAt: host.lastOnlineAt,
    }));
  }

  async addHost(input: { connection: string; label?: string }): Promise<string> {
    return (await this.local.addHost(input)).registrationId;
  }

  async updateHost(registrationId: string, changes: HostChanges): Promise<void> {
    await this.local.updateHost(registrationId, changes);
  }

  async removeHost(registrationId: string): Promise<void> {
    await this.local.removeHost(registrationId);
  }

  async pairingLink(): Promise<{ url: string; relayEnabled: boolean }> {
    const offer = await this.local.getDaemonPairingOffer();
    if (!offer.url) {
      throw new Error(
        "This host has no pairing link while its relay is off. Add it by address, as host:port.",
      );
    }
    return { url: offer.url, relayEnabled: offer.relayEnabled };
  }

  async connect(serverId: string): Promise<PeerConnection> {
    const scopeId = randomUUID();
    const routeId = await this.local.openHostRoute(serverId, scopeId);
    const client = new this.library.DaemonClient({
      url: "ws://routed-host/ws",
      clientId: scopeId,
      clientType: "cli",
      transportFactory: this.library.createHostChannelTransport(this.local, serverId, scopeId, routeId),
      reconnect: { enabled: false },
    });
    try {
      await client.connect();
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error;
    }
    return new DaemonPeerConnection(client);
  }
}

class DaemonPeerConnection implements PeerConnection {
  readonly closed: Promise<string | null>;
  private readonly client: DaemonClientLike;
  private finish: (reason: string | null) => void = () => undefined;
  private feedSubscription: OwnedSubscriptionLike | null = null;
  private closing: Promise<void> | null = null;
  private stopStatus: () => void;

  constructor(client: DaemonClientLike) {
    this.client = client;
    this.closed = new Promise((resolve) => {
      this.finish = resolve;
    });
    this.stopStatus = client.subscribeConnectionStatus((state) => {
      if (state.status === "disconnected" || state.status === "disposed") {
        this.finish(state.reason ?? "The other host went offline");
      }
    });
  }

  async exchange(input: { from: Peer; digest: Digest }): Promise<{ digest: Digest; entries: Entry[] }> {
    const output = await this.client.invokePluginRpc(PLUGIN_ID, exchangeRpc.name, input);
    return exchangeRpc.output.parse(output) as { digest: Digest; entries: Entry[] };
  }

  async push(input: { from: Peer; entries: Entry[] }): Promise<{ accepted: number }> {
    return pushRpc.output.parse(await this.client.invokePluginRpc(PLUGIN_ID, pushRpc.name, input));
  }

  async feed(from: Peer, onEntries: (entries: Entry[]) => void): Promise<void> {
    const subscription = this.client.observePluginRpc(PLUGIN_ID, feedSubscription.name, { from });
    this.feedSubscription = subscription;
    subscription.subscribe({
      snapshot: () => undefined,
      update: (message) => {
        if (message.type === "plugin.rpc.event") {
          const event = (message.payload as { event?: unknown } | undefined)?.event;
          const parsed = feedSubscription.event.safeParse(event);
          if (parsed.success) onEntries(parsed.data.entries as Entry[]);
        } else if (message.type === "plugin.rpc.closed") {
          const error = (message.payload as { error?: unknown } | undefined)?.error;
          this.finish(typeof error === "string" ? error : "The other host ended the sync feed");
        }
      },
      error: (error) => this.finish(error instanceof Error ? error.message : String(error)),
    });
    await subscription.ready;
  }

  close(): Promise<void> {
    this.closing ??= this.shutdown();
    return this.closing;
  }

  private async shutdown(): Promise<void> {
    this.stopStatus();
    this.finish("Closed");
    await this.feedSubscription?.release().catch(() => undefined);
    await this.client.close().catch(() => undefined);
  }
}
