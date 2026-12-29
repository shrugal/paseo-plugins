import type { Peer } from "../shared/contract";
import type { Entry, JsonValue, Scope } from "./entries";
import type { Digest, ReplicaState } from "./replica";

export interface LocalView {
  values: Map<string, JsonValue>;
  installed: string[];
  localOnly: string[];
  names: Map<string, string>;
  sources: Map<string, SourceView>;
}

export interface SourceView {
  /** The folder it runs from, or the store, Git or npm source with its revision. */
  label: string;
  /** The local folder it runs from, or last ran from. */
  folder: string | null;
  /** Whether the version it ran before its local folder is still on disk. */
  hasPrevious: boolean;
}

export interface LocalPort {
  snapshot(): Promise<LocalView>;
  /** Takes on an entry. Returns settings as the plugin stored them, which can differ from the entry. */
  apply(entry: Entry, view: LocalView, scope: Scope): Promise<JsonValue | void>;
  watch(onChange: () => void): () => void;
  /** Runs an installed plugin from a folder without uninstalling it. */
  useFolder(pluginId: string, folder: string): Promise<void>;
  /** Goes back to the version from before `useFolder`. False if it is no longer on disk. */
  usePrevious(pluginId: string): Promise<boolean>;
  /** Replaces a plugin that runs from a folder with a synced version, and keeps the settings `keep` allows. */
  reinstall(pluginId: string, value: JsonValue, keep: KeepSettings): Promise<void>;
}

export type KeepSettings = (key: string, stored: JsonValue) => boolean;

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
