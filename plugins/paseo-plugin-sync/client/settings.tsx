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
import { ScrollView, Text, View } from "react-native";
import {
  PLUGIN_ID,
  publishRpc,
  statusSubscription,
  syncNowRpc,
  type Activity,
  type PluginStatus,
  type SyncStatus,
} from "../shared/contract";
import { syncSettings, type SyncConfig } from "../shared/settings";
import { HostsSection } from "./hosts";
import { clock, errorText, makeStyles, toggle, type Styles } from "./styles";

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
      toast.show(errorText(error), { variant: "error" });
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

      <HostsSection
        status={status}
        config={config}
        saving={settings.saving}
        update={update}
        styles={styles}
      />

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
        hint={pluginHint(plugin, self)}
        error={plugin.note?.tone === "error" ? noteText(plugin.note) : null}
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

function pluginHint(plugin: PluginStatus, self: boolean): string | undefined {
  const parts = [
    self ? "Updates Plugin sync itself on linked hosts. Its own settings always stay here." : null,
    plugin.note && plugin.note.tone !== "error" ? noteText(plugin.note) : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(" ") : undefined;
}

function noteText(note: NonNullable<PluginStatus["note"]>): string {
  return note.retryAt ? `${note.text}. Next try at ${clock(note.retryAt, true)}.` : note.text;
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

function stateError(status: SyncStatus | null, live: ReturnType<typeof useSubscription>): string | null {
  if (live.status === "error") return live.error.message;
  if (status?.state === "error") return status.error ?? "Plugin sync failed to start";
  return null;
}
