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
  serverId: string;
  label: string;
  online: boolean;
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
  connect(serverId: string): Promise<PeerConnection>;
}

export interface StatePort {
  save(state: ReplicaState): void;
  flush(): Promise<void>;
}
