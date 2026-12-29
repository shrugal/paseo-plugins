import { useRpc } from "@getpaseo/plugin/client";
import {
  copyText,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  useToast,
  type SettingsInputHandle,
} from "@getpaseo/plugin/client/ui";
import React, { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  hostAddRpc,
  hostRemoveRpc,
  hostUpdateRpc,
  pairingLinkRpc,
  type HostStatus,
  type SyncStatus,
} from "../shared/contract";
import type { SyncConfig } from "../shared/settings";
import { clock, errorText, toggle, type Styles } from "./styles";

type Run = (id: string, action: () => Promise<string | null>) => void;

const CONFIRM_MS = 5000;

export function HostsSection({
  status,
  config,
  saving,
  update,
  styles,
}: {
  status: SyncStatus | null;
  config: SyncConfig;
  saving: boolean;
  update: (patch: Partial<SyncConfig>) => void;
  styles: Styles;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const run: Run = (id, action) => {
    setBusy(id);
    action()
      .then((message) => {
        if (message) toast.show(message, { variant: "success" });
      })
      .catch((error: unknown) => toast.show(errorText(error), { variant: "error" }))
      .finally(() => setBusy(null));
  };
  const hosts = status?.hosts ?? [];
  const manageable = status?.canManageHosts ?? false;

  return (
    <>
      <SettingsSection title="Hosts">
        <View style={styles.stack}>
          {hosts.length === 0 ? (
            <SettingsCard>
              <SettingsRow
                label="No hosts yet"
                hint="Connect one below. A link in one direction is enough, and changes also travel through hosts in between."
              />
            </SettingsCard>
          ) : null}
          {hosts.map((host) =>
            host.registrationId ? (
              <HostCard
                key={host.registrationId}
                host={{ ...host, registrationId: host.registrationId }}
                config={config}
                saving={saving}
                update={update}
                busy={busy === host.registrationId}
                run={run}
                manageable={manageable}
                styles={styles}
              />
            ) : (
              <RemoteHostCard key={host.serverId} host={host} config={config} styles={styles} />
            ),
          )}
        </View>
      </SettingsSection>
      {manageable ? (
        <SettingsSection title="Connect">
          <AddHost busy={busy} run={run} />
        </SettingsSection>
      ) : null}
    </>
  );
}

function HostCard({
  host,
  config,
  saving,
  update,
  busy,
  run,
  manageable,
  styles,
}: {
  host: HostStatus & { registrationId: string };
  config: SyncConfig;
  saving: boolean;
  update: (patch: Partial<SyncConfig>) => void;
  busy: boolean;
  run: Run;
  manageable: boolean;
  styles: Styles;
}) {
  const updateHost = useRpc(hostUpdateRpc);
  const removeHost = useRpc(hostRemoveRpc);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(host.label);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (!confirming) return;
    const timer = setTimeout(() => setConfirming(false), CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [confirming]);
  const { registrationId } = host;

  return (
    <SettingsCard>
      <HostHeader host={host} config={config} styles={styles} />
      {config.peers === "selected" && host.serverId ? (
        <SettingsSwitch
          label="Sync with this host"
          value={host.selected}
          disabled={saving || !config.enabled}
          onValueChange={(on) =>
            update({ selectedPeers: toggle(config.selectedPeers, host.serverId as string, on) })
          }
        />
      ) : null}
      {manageable ? (
        <>
          <SettingsSwitch
            label="Connect"
            hint="Off keeps the host in the list without connecting to it."
            value={host.enabled}
            disabled={busy}
            onValueChange={(enabled) =>
              run(registrationId, async () => {
                await updateHost({ registrationId, enabled });
                return null;
              })
            }
          />
          {renaming ? (
            <>
              <SettingsInput
                label="Name"
                hint="Leave empty to show the address."
                initialValue={host.label === host.target ? "" : host.label}
                placeholder={host.target ?? undefined}
                disabled={busy}
                onChangeText={setName}
              />
              <SettingsAction
                label="Save the name"
                actionLabel="Save"
                disabled={busy}
                onPress={() =>
                  run(registrationId, async () => {
                    await updateHost({ registrationId, label: name.trim() || null });
                    setRenaming(false);
                    return null;
                  })
                }
              />
            </>
          ) : (
            <SettingsAction
              label="Name"
              hint={host.label}
              actionLabel="Rename"
              disabled={busy}
              onPress={() => {
                setName(host.label);
                setRenaming(true);
              }}
            />
          )}
          <SettingsAction
            label={confirming ? "Remove this host?" : "Remove"}
            hint={
              confirming
                ? "Paseo stops connecting to it. Plugins and settings on both hosts stay as they are."
                : undefined
            }
            actionLabel={confirming ? "Remove" : "Remove…"}
            disabled={busy}
            onPress={() => {
              if (!confirming) {
                setConfirming(true);
                return;
              }
              setConfirming(false);
              run(registrationId, async () => {
                await removeHost({ registrationId });
                return `Removed ${host.label}`;
              });
            }}
          />
        </>
      ) : null}
    </SettingsCard>
  );
}

const CONNECTION: Record<HostStatus["connection"], string> = {
  online: "Online",
  connecting: "Connecting…",
  offline: "Offline",
  error: "Cannot connect",
  disabled: "Off",
};

function syncState(
  host: HostStatus,
  config: SyncConfig,
): { label: string; tone: "good" | "muted" | "warn" | "error"; error: string | null } {
  if (!config.enabled) return { label: "Off on this host", tone: "muted", error: null };
  if (host.sync?.status === "online") return { label: "Syncing", tone: "good", error: null };
  if (!host.enabled) return { label: "Not connected", tone: "muted", error: null };
  if (!host.serverId) return { label: "Waiting for the first connection", tone: "muted", error: null };
  if (!host.selected) return { label: "Not chosen", tone: "muted", error: null };
  const sync = host.sync;
  if (!sync || sync.status === "offline")
    return { label: "Waiting for the host", tone: "muted", error: null };
  if (sync.status === "connecting") return { label: "Connecting…", tone: "muted", error: null };
  return { label: "Not syncing", tone: "error", error: sync.detail };
}

function AddHost({ busy, run }: { busy: string | null; run: Run }) {
  const addHost = useRpc(hostAddRpc);
  const pairingLink = useRpc(pairingLinkRpc);
  const connectionInput = useRef<SettingsInputHandle>(null);
  const nameInput = useRef<SettingsInputHandle>(null);
  const [connection, setConnection] = useState("");
  const [name, setName] = useState("");

  return (
    <SettingsCard>
      <SettingsInput
        ref={connectionInput}
        label="Connection"
        hint="The other host's pairing link, host:port, or ssh://. Copy a pairing link on the other host below, or run paseo pair there. If that host needs a password or an invite, use its address: tcp://host:port?password=…"
        placeholder="Pairing link or host:port"
        disabled={busy === "add"}
        onChangeText={setConnection}
      />
      <SettingsInput
        ref={nameInput}
        label="Name"
        hint="Optional."
        placeholder="Laptop"
        disabled={busy === "add"}
        onChangeText={setName}
      />
      <SettingsAction
        label="Add the host"
        hint="Links from this host. The other host needs Plugin sync too."
        actionLabel="Add"
        disabled={busy === "add" || !connection.trim()}
        onPress={() =>
          run("add", async () => {
            await addHost({ connection: connection.trim(), ...(name.trim() ? { label: name.trim() } : {}) });
            connectionInput.current?.replaceText("");
            nameInput.current?.replaceText("");
            setConnection("");
            setName("");
            return "Host added";
          })
        }
      />
      <SettingsAction
        label="This host's pairing link"
        hint="Copies a link to add on another host. Anyone with it can connect to this host, so share it only with your own machines."
        actionLabel="Copy"
        disabled={busy === "pairing"}
        onPress={() =>
          run("pairing", async () => {
            const offer = await pairingLink({});
            await copyText(offer.url);
            return offer.relayEnabled
              ? "Pairing link copied"
              : "Pairing link copied. The relay is off here, so the other host must reach this one directly.";
          })
        }
      />
    </SettingsCard>
  );
}

function RemoteHostCard({ host, config, styles }: { host: HostStatus; config: SyncConfig; styles: Styles }) {
  return (
    <SettingsCard>
      <HostHeader host={host} config={config} styles={styles} />
    </SettingsCard>
  );
}

function HostHeader({ host, config, styles }: { host: HostStatus; config: SyncConfig; styles: Styles }) {
  const sync = syncState(host, config);
  const lastSync = host.sync?.lastSync ? `last sync ${clock(host.sync.lastSync)}` : null;
  const problem = ["offline", "error", "connecting"].includes(host.connection)
    ? CONNECTION[host.connection]
    : null;
  const details = host.registrationId
    ? [host.linkedFromThere ? "Outbound and inbound" : "Outbound", host.target, problem, lastSync]
    : ["Inbound", lastSync, "rename or remove it on that host"];
  return (
    <SettingsRow
      label={host.label}
      hint={details.filter(Boolean).join(" · ")}
      error={host.error ?? sync.error}
    >
      <Text style={styles[sync.tone]}>{sync.label}</Text>
    </SettingsRow>
  );
}
