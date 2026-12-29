import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSettings, useSubscription, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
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
import { allSettingsRule, syncSettings, type SyncConfig } from "../shared/settings";
import { HostsSection } from "./hosts";
import { RemovalRows, SourceDetails, SourceRow } from "./sources";
import { capitalize, clock, errorText, makeStyles, toggle, type Styles } from "./styles";

const PLUGINS_INFO =
  "A plugin's switch covers only this host. Off, this host neither sends its changes to the plugin nor " +
  "applies changes from other hosts, but it still passes them on. The switch itself installs or removes " +
  "nothing. After an uninstall you have a minute to keep the plugin on the other hosts. Turned back on, the plugin " +
  "takes the version the other hosts sync. If no other host syncs it, this host's version is sent instead. " +
  "Turn off All settings in a plugin's details to sync only the plugin, so its settings, including ones it saves " +
  "later, stay as they are on this host.";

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

      <SettingsSection title="Plugins" info={PLUGINS_INFO}>
        <SettingsCard>
          {(status?.plugins ?? []).map((plugin) => (
            <PluginRows
              key={plugin.id}
              plugin={plugin}
              config={config}
              saving={settings.saving}
              update={update}
              theme={theme}
              styles={styles}
            />
          ))}
        </SettingsCard>
      </SettingsSection>

      <FieldsSection
        config={config}
        plugins={status?.plugins ?? []}
        saving={settings.saving}
        update={update}
      />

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
  theme,
  styles,
}: {
  plugin: PluginStatus;
  config: SyncConfig;
  saving: boolean;
  update: (patch: Partial<SyncConfig>) => void;
  theme: PluginTheme;
  styles: Styles;
}) {
  const [managing, setManaging] = useState(false);
  if (plugin.removalAt !== null) {
    return (
      <RemovalRows
        plugin={plugin}
        removalAt={plugin.removalAt}
        saving={saving}
        onKeepElsewhere={() => update({ excludePlugins: toggle(config.excludePlugins, plugin.id, true) })}
      />
    );
  }
  const self = plugin.id === PLUGIN_ID;
  const synced = plugin.mode === "synced";
  const setSynced = (on: boolean) =>
    update(self ? { syncSelf: on } : { excludePlugins: toggle(config.excludePlugins, plugin.id, !on) });
  return (
    <>
      <SettingsSwitch
        label={plugin.name ?? plugin.id}
        hint={pluginHint(plugin, managing)}
        error={plugin.note?.tone === "error" ? noteText(plugin.note) : null}
        value={synced}
        disabled={saving || plugin.mode === "local"}
        onValueChange={setSynced}
      />
      {managing ? (
        <>
          <SourceDetails plugin={plugin} theme={theme} styles={styles} onClose={() => setManaging(false)} />
          {synced && !self ? (
            <SettingsRows plugin={plugin} config={config} saving={saving} update={update} />
          ) : null}
        </>
      ) : (
        <SourceRow
          plugin={plugin}
          theme={theme}
          styles={styles}
          open={false}
          onPress={() => setManaging(true)}
        />
      )}
    </>
  );
}

function SettingsRows({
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
  const all = !plugin.allSettingsExcluded;
  // A single group needs its own switch only to turn it back on; "All settings" covers it otherwise.
  const groups = !all
    ? []
    : plugin.settings.length > 1
      ? plugin.settings
      : plugin.settings.filter((group) => group.excluded);
  return (
    <>
      <SettingsSwitch
        label="↳ All settings"
        hint={all ? undefined : "Only the plugin syncs. Its settings stay as they are on this host."}
        value={all}
        disabled={saving}
        onValueChange={(on) =>
          update({ excludeSettings: toggle(config.excludeSettings, allSettingsRule(plugin.id), !on) })
        }
      />
      {groups.map((group) => (
        <SettingsSwitch
          key={group.id}
          label={`↳ ${capitalize(group.id)} settings`}
          hint={group.fields.length > 0 ? `Kept on this host: ${group.fields.join(", ")}` : undefined}
          value={!group.excluded}
          disabled={saving}
          onValueChange={(on) =>
            update({
              excludeSettings: toggle(config.excludeSettings, `${plugin.id}/${group.id}`, !on),
            })
          }
        />
      ))}
    </>
  );
}

/** What is happening to the plugin right now and, in its details, what its switch does. */
function pluginHint(plugin: PluginStatus, managing: boolean): string | undefined {
  const parts = [
    managing && plugin.mode === "local"
      ? "Runs from a local folder, so it is not synced on this host."
      : null,
    managing && plugin.mode !== "local" && plugin.id === PLUGIN_ID
      ? "Updates Plugin sync itself on linked hosts. Its own settings always stay here."
      : null,
    plugin.note && plugin.note.tone !== "error" ? noteText(plugin.note) : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(" ") : undefined;
}

function noteText(note: NonNullable<PluginStatus["note"]>): string {
  return note.retryAt ? `${note.text}. Next try at ${clock(note.retryAt, true)}.` : note.text;
}

function FieldsSection({
  config,
  plugins,
  saving,
  update,
}: {
  config: SyncConfig;
  plugins: readonly PluginStatus[];
  saving: boolean;
  update: (patch: Partial<SyncConfig>) => void;
}) {
  const rules = config.excludeSettings.filter((rule) => rule.includes("."));
  const setRules = (next: string[]) =>
    update({ excludeSettings: [...config.excludeSettings.filter((rule) => !rule.includes(".")), ...next] });
  return (
    <>
      <SettingsSection title="Fields kept on this host">
        <SettingsCard>
          {rules.length === 0 ? (
            <SettingsRow
              label="No fields yet"
              hint="Add one below. A field listed here keeps its value on this host while the rest of its settings sync."
            />
          ) : (
            rules.map((rule) => (
              <SettingsAction
                key={rule}
                label={rule}
                hint={fieldHint(rule, plugins)}
                actionLabel="Remove"
                disabled={saving}
                onPress={() => setRules(rules.filter((other) => other !== rule))}
              />
            ))
          )}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Add a field">
        <AddField
          plugins={plugins}
          rules={rules}
          saving={saving}
          onAdd={(rule) => setRules([...rules, rule])}
        />
      </SettingsSection>
    </>
  );
}

function AddField({
  plugins,
  rules,
  saving,
  onAdd,
}: {
  plugins: readonly PluginStatus[];
  rules: readonly string[];
  saving: boolean;
  onAdd: (rule: string) => void;
}) {
  const [groupChoice, setGroupChoice] = useState("");
  const [fieldChoice, setFieldChoice] = useState("");
  const groups = plugins.flatMap((plugin) =>
    plugin.mode !== "synced" || plugin.id === PLUGIN_ID
      ? []
      : plugin.settings
          .filter((group) => !group.excluded && group.allFields.length > 0)
          .map((group) => ({
            value: `${plugin.id}/${group.id}`,
            label: `${plugin.name ?? plugin.id} · ${capitalize(group.id)} settings`,
            fields: group.allFields,
          })),
  );
  const group = groups.find((candidate) => candidate.value === groupChoice) ?? groups[0];
  if (!group) {
    return (
      <SettingsCard>
        <SettingsRow
          label="No settings to choose from yet"
          hint="Settings show up here once a synced plugin has saved them on one of your hosts."
        />
      </SettingsCard>
    );
  }
  const fields = group.fields.filter((name) => !rules.includes(`${group.value}.${name}`));
  const field = fields.includes(fieldChoice) ? fieldChoice : fields[0];
  const rule = field ? `${group.value}.${field}` : null;
  return (
    <SettingsCard>
      <SettingsSelect
        label="Settings"
        value={group.value}
        options={groups.map(({ value, label }) => ({ value, label }))}
        disabled={saving}
        onValueChange={setGroupChoice}
      />
      {field ? (
        <SettingsSelect
          label="Field"
          value={field}
          options={fields.map((name) => ({ value: name, label: name }))}
          disabled={saving}
          onValueChange={setFieldChoice}
        />
      ) : (
        <SettingsRow label="Field" hint="Every field of these settings is kept on this host already." />
      )}
      <SettingsAction
        label="Keep it on this host"
        hint={rule ?? undefined}
        actionLabel="Add"
        disabled={saving || !rule}
        onPress={() => {
          if (rule) onAdd(rule);
        }}
      />
    </SettingsCard>
  );
}

function fieldHint(rule: string, plugins: readonly PluginStatus[]): string {
  const [pluginId = "", group = ""] = rule.slice(0, rule.indexOf(".")).split("/");
  const plugin = plugins.find((candidate) => candidate.id === pluginId);
  if (!plugin) return "Plugin not installed here";
  return `${plugin.name ?? plugin.id} · ${capitalize(group)} settings`;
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

function stateError(status: SyncStatus | null, live: ReturnType<typeof useSubscription>): string | null {
  if (live.status === "error") return live.error.message;
  if (status?.state === "error") return status.error ?? "Plugin sync failed to start";
  return null;
}
