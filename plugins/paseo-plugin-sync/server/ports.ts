import type { Peer } from "../shared/contract";
import type { Entry, JsonValue, Scope } from "./entries";
import type { Digest, ReplicaState } from "./replica";

export interface LocalView {
  values: Map<string, JsonValue>;
  installed: string[];
  localOnly: string[];
  names: Map<string, string>;
}

export interface LocalPort {
  snapshot(): Promise<LocalView>;
  apply(entry: Entry, view: LocalView, scope: Scope): Promise<void>;
  watch(onChange: () => void): () => void;
}

export class WaitingError extends Error {}

export interface HostInfo {
  registrationId: string;
  serverId: string | null;
  label: string;
  target: string;
  enabled: boolean;
  status: "online" | "connecting" | "offline" | "error" | "disabled";
  error: string | null;
  lastOnlineAt: string | null;
}

export interface HostChanges {
  label?: string | null;
  enabled?: boolean;
}

export interface PeerConnection {
  readonly closed: Promise<string | null>;
  exchange(input: { from: Peer; digest: Digest }): Promise<{ digest: Digest; entries: Entry[] }>;
  push(input: { from: Peer; entries: Entry[] }): Promise<{ accepted: number }>;
  feed(from: Peer, onEntries: (entries: Entry[]) => void): Promise<void>;
  close(): Promise<void>;
}

export interface PeerTransport {
  hosts(): Promise<HostInfo[]>;
  watchHosts(onHosts: (hosts: HostInfo[]) => void): () => void;
  connect(serverId: string): Promise<PeerConnection>;
  addHost(input: { connection: string; label?: string }): Promise<string>;
  updateHost(registrationId: string, changes: HostChanges): Promise<void>;
  removeHost(registrationId: string): Promise<void>;
  pairingLink(): Promise<{ url: string; relayEnabled: boolean }>;
}

export interface StatePort {
  save(state: ReplicaState): void;
  flush(): Promise<void>;
}
