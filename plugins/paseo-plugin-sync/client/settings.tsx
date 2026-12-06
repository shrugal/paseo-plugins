import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSettings, useSubscription, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import React, { useMemo, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import {
  PLUGIN_ID,
  publishRpc,
  statusSubscription,
  syncNowRpc,
  type Activity,
  type PeerStatus,
  type PluginStatus,
  type SyncStatus,
} from "../shared/contract";
import { syncSettings, type SyncConfig } from "../shared/settings";

type Styles = ReturnType<typeof makeStyles>;

export function SyncSettings({ theme }: PluginSurfaceProps) {
  const styles = useMemo(() => makeStyles(theme), [theme]);
  const settings = useSettings(syncSettings);
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const live = useSubscription(statusSubscription, {}, setStatus);
  const syncNow = useRpc(syncNowRpc);
  const publish = useRpc(publishRpc);
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  if (settings.status !== "ready") {
    return (
      <ScrollView style={styles.screen} contentContainerStyle={styles.scroll}>
        <Text style={settings.status === "loading" ? styles.muted : styles.error}>
          {settings.status === "loading" ? "Loading…" : settings.error}
        </Text>
      </ScrollView>
    );
  }
  const config = settings.values;
  const update = (patch: Partial<SyncConfig>) =>
    void settings.save({ ...config, ...patch }, settings.revision);
  const run = async (action: () => Promise<string>) => {
    setBusy(true);
    try {
      toast.show(await action(), { variant: "success" });
    } catch (error) {
      toast.show(error instanceof Error ? error.message : String(error), { variant: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.scroll}>
      <SettingsSection title="Plugin sync">
        <SettingsCard>
          <SettingsSwitch
            label="Sync this host"
            hint="Keeps plugins and their settings the same on linked hosts. The newest change wins."
            value={config.enabled}
            disabled={settings.saving}
            error={settings.saveError ?? stateError(status, live)}
            onValueChange={(enabled) => update({ enabled })}
          />
          <SettingsSelect
            label="Sync with"
            value={config.peers}
            options={[
              { label: "All linked hosts", value: "all" },
              { label: "Chosen hosts", value: "selected" },
            ]}
            disabled={settings.saving || !config.enabled}
            onValueChange={(peers) => update({ peers })}
          />
          {config.peers === "selected"
            ? (status?.hosts ?? []).map((host) => (
                <SettingsSwitch
                  key={host.serverId}
                  label={host.label}
                  value={config.selectedPeers.includes(host.serverId)}
                  disabled={settings.saving || !config.enabled}
                  onValueChange={(on) =>
                    update({ selectedPeers: toggle(config.selectedPeers, host.serverId, on) })
                  }
                />
              ))
            : null}
          <SettingsAction
            label="Sync now"
            hint="Checks every linked host and retries anything that is waiting."
            actionLabel="Sync now"
            disabled={busy || !config.enabled || status?.state !== "running"}
            onPress={() => void run(async () => (await syncNow({}), "Synced"))}
          />
          <SettingsAction
            label="Publish this host's setup"
            hint="Makes this host's plugins and settings the newest version on every linked host."
            actionLabel="Publish"
            disabled={busy || !config.enabled || status?.state !== "running"}
            onPress={() => void run(async () => `Published ${(await publish({})).published} items`)}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Hosts">
        <SettingsCard>
          {(status?.peers ?? []).length === 0 ? (
            <SettingsRow
              label="No linked hosts yet"
              hint="Link hosts in Paseo's host settings or with paseo host add, then install Plugin sync on each of them."
            />
          ) : (
            status!.peers.map((peer) => <PeerRow key={peer.serverId} peer={peer} styles={styles} />)
          )}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Plugins">
        <SettingsCard>
          {(status?.plugins ?? []).map((plugin) => (
            <PluginRows
              key={plugin.id}
              plugin={plugin}
              config={config}
              saving={settings.saving}
              update={update}
            />
          ))}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Fields kept on this host">
        <FieldRules config={config} saving={settings.saving} update={update} />
      </SettingsSection>

      <SettingsSection title="Activity">
        <SettingsCard>
          {(status?.activity ?? []).length === 0 ? (
            <SettingsRow label="Nothing synced yet" />
          ) : (
            <View style={styles.activity}>
              {status!.activity.slice(0, 20).map((item, index) => (
                <ActivityRow key={`${item.time}-${index}`} item={item} styles={styles} theme={theme} />
              ))}
            </View>
          )}
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}

function PeerRow({ peer, styles }: { peer: PeerStatus; styles: Styles }) {
  const direction = peer.direction === "outgoing" ? "Linked from this host" : "Linked from that host";
  const synced = peer.lastSync ? ` · last sync ${clock(peer.lastSync)}` : "";
  return (
    <SettingsRow
      label={peer.label}
      hint={`${direction}${synced}`}
      error={peer.status === "error" ? peer.detail : null}
    >
      <Text style={styles.muted}>{PEER_STATE[peer.status]}</Text>
    </SettingsRow>
  );
}

const PEER_STATE: Record<PeerStatus["status"], string> = {
  online: "Online",
  connecting: "Connecting…",
  offline: "Offline",
  error: "Not syncing",
};

function PluginRows({
  plugin,
  config,
  saving,
  update,
}: {
  plugin: PluginStatus;
  config: SyncConfig;
  saving: boolean;
  update: (patch: Partial<SyncConfig>) => void;
}) {
  const name = plugin.name ?? plugin.id;
  if (plugin.mode === "local") {
    return (
      <SettingsRow label={name} hint="Installed from a local folder, so it stays on this host.">
        {null}
      </SettingsRow>
    );
  }
  const self = plugin.id === PLUGIN_ID;
  const synced = plugin.mode === "synced";
  const setSynced = (on: boolean) =>
    update(self ? { syncSelf: on } : { excludePlugins: toggle(config.excludePlugins, plugin.id, !on) });
  return (
    <>
      <SettingsSwitch
        label={name}
        hint={
          self ? "Updates Plugin sync itself on linked hosts. Its own settings always stay here." : undefined
        }
        error={plugin.waiting}
        value={synced}
        disabled={saving}
        onValueChange={setSynced}
      />
      {synced && !self
        ? plugin.settings.map((group) => (
            <SettingsSwitch
              key={group.id}
              label={`${name}: ${group.id} settings`}
              hint={group.fields.length > 0 ? `Kept on this host: ${group.fields.join(", ")}` : undefined}
              value={!group.excluded}
              disabled={saving}
              onValueChange={(on) =>
                update({
                  excludeSettings: toggle(config.excludeSettings, `${plugin.id}/${group.id}`, !on),
                })
              }
            />
          ))
        : null}
    </>
  );
}

function FieldRules({
  config,
  saving,
  update,
}: {
  config: SyncConfig;
  saving: boolean;
  update: (patch: Partial<SyncConfig>) => void;
}) {
  const current = config.excludeSettings.filter((rule) => rule.includes("."));
  const [text, setText] = useState(current.join(", "));
  const rules = parseRules(text);
  const changed = rules.join(",") !== current.join(",");
  return (
    <SettingsCard>
      <SettingsInput
        label="Settings fields"
        hint="Comma-separated, as plugin/settings.field, for example gitlab/features.explorer. These keep their value on this host."
        initialValue={current.join(", ")}
        placeholder="plugin/settings.field"
        disabled={saving}
        onChangeText={setText}
      />
      <SettingsAction
        label="Save fields"
        actionLabel="Save"
        disabled={saving || !changed}
        onPress={() =>
          update({
            excludeSettings: [...config.excludeSettings.filter((rule) => !rule.includes(".")), ...rules],
          })
        }
      />
    </SettingsCard>
  );
}

function ActivityRow({ item, styles, theme }: { item: Activity; styles: Styles; theme: PluginTheme }) {
  const color = {
    info: theme.colors.foreground,
    good: theme.colors.statusSuccess,
    warn: theme.colors.statusWarning,
    bad: theme.colors.statusDanger,
  }[item.tone];
  return (
    <View style={styles.activityRow}>
      <Text style={styles.time}>{clock(item.time)}</Text>
      <Text style={[styles.text, { color }]}>{item.text}</Text>
    </View>
  );
}

export function parseRules(text: string): string[] {
  return [
    ...new Set(
      text
        .split(",")
        .map((rule) => rule.trim())
        .filter((rule) => /^[^/\s]+\/[^.\s]+\.\S+$/.test(rule)),
    ),
  ];
}

function toggle(list: readonly string[], value: string, include: boolean): string[] {
  const rest = list.filter((item) => item !== value);
  return include ? [...rest, value] : rest;
}

function stateError(status: SyncStatus | null, live: ReturnType<typeof useSubscription>): string | null {
  if (live.status === "error") return live.error.message;
  if (status?.state === "error") return status.error ?? "Plugin sync failed to start";
  return null;
}

function clock(time: number): string {
  return new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function makeStyles(theme: PluginTheme) {
  const { colors } = theme;
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.surface0 },
    scroll: { padding: 12, gap: 12 },
    text: { color: colors.foreground, fontSize: 13, lineHeight: 18, flexShrink: 1 },
    muted: { color: colors.foregroundMuted, fontSize: 13 },
    error: { color: colors.statusDanger, fontSize: 13 },
    activity: { padding: 12, gap: 6 },
    activityRow: { flexDirection: "row", gap: 10 },
    time: { color: colors.foregroundMuted, fontSize: 12, lineHeight: 18, fontVariant: ["tabular-nums"] },
  });
}
