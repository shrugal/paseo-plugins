import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, SettingsAction, SettingsInput, SettingsRow, useToast } from "@getpaseo/plugin/client/ui";
import React, { useState } from "react";
import { Pressable } from "react-native";
import { leaveFolderRpc, PLUGIN_ID, removalRpc, useFolderRpc, type PluginStatus } from "../shared/contract";
import { clock, errorText, type Styles } from "./styles";

/** Runs one action at a time and shows how it went. */
function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = (action: () => Promise<string>) => {
    setBusy(true);
    action()
      .then((message) => toast.show(message, { variant: "success" }))
      .catch((error: unknown) => toast.show(errorText(error), { variant: "error" }))
      .finally(() => setBusy(false));
  };
  return { busy, run };
}

/** Where a plugin is installed from, with the button that opens its details or goes back from them. */
export function SourceRow({
  plugin,
  theme,
  styles,
  open,
  disabled = false,
  onPress,
}: {
  plugin: PluginStatus;
  theme: PluginTheme;
  styles: Styles;
  open: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const name = plugin.name ?? plugin.id;
  const source = describeSource(plugin);
  return (
    <SettingsRow label={`↳ ${source.type}`} hint={source.location}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={open ? `Close the details of ${name}` : `Manage ${name}`}
        disabled={disabled}
        hitSlop={6}
        style={({ pressed }) => [styles.iconButton, (pressed || disabled) && styles.pressed]}
        onPress={onPress}
      >
        <Icon name={open ? "Undo2" : "Settings"} size={16} color={theme.colors.foreground} />
      </Pressable>
    </SettingsRow>
  );
}

/** The source again, with the switch to a local folder and back. */
export function SourceDetails({
  plugin,
  theme,
  styles,
  onClose,
}: {
  plugin: PluginStatus;
  theme: PluginTheme;
  styles: Styles;
  onClose: () => void;
}) {
  const switchToFolder = useRpc(useFolderRpc);
  const leaveFolder = useRpc(leaveFolderRpc);
  const { busy, run } = useAction();
  const [folder, setFolder] = useState(plugin.folder ?? "");
  const pluginId = plugin.id;
  const name = plugin.name ?? pluginId;
  const current = plugin.mode === "local" && folder.trim() === plugin.folder;
  const restart = pluginId === PLUGIN_ID ? " Plugin sync restarts to do this." : "";

  return (
    <>
      <SourceRow plugin={plugin} theme={theme} styles={styles} open disabled={busy} onPress={onClose} />
      {plugin.installed ? (
        <>
          <SettingsInput
            label="↳ Folder"
            hint="Full path on this host to a folder with the plugin's paseo-plugin.json."
            initialValue={folder}
            placeholder="/path/to/plugin"
            disabled={busy}
            onChangeText={setFolder}
          />
          <SettingsAction
            label="↳ Run from this folder"
            hint={`Only on this host. Other hosts keep their version, and settings stay.${restart}`}
            actionLabel="Use folder"
            disabled={busy || current || !folder.trim()}
            onPress={() =>
              run(async () => {
                await switchToFolder({ pluginId, folder });
                onClose();
                return `${name} runs from the folder`;
              })
            }
          />
        </>
      ) : null}
      {plugin.restore ? (
        <SettingsAction
          label={plugin.restore === "synced" ? "↳ Synced version" : "↳ Previous version"}
          hint={
            (plugin.restore === "synced"
              ? "Leaves the folder and takes the version and settings the other hosts sync."
              : "Leaves the folder and runs the version from before it.") + restart
          }
          actionLabel={plugin.restore === "synced" ? "Use synced version" : "Use previous version"}
          disabled={busy}
          onPress={() =>
            run(async () => {
              await leaveFolder({ pluginId });
              onClose();
              return `${name} no longer runs from the folder`;
            })
          }
        />
      ) : null}
    </>
  );
}

function describeSource(plugin: PluginStatus): { type: string; location?: string } {
  if (!plugin.installed || !plugin.source) {
    return { type: plugin.mode === "synced" ? "Not installed here yet" : "Not installed" };
  }
  if (plugin.mode === "local") return { type: "Local folder", location: plugin.source };
  if (plugin.source.startsWith("git:")) return { type: "Git", location: plugin.source.slice("git:".length) };
  if (plugin.source.startsWith("npm:")) return { type: "npm", location: plugin.source.slice("npm:".length) };
  return { type: "Store", location: plugin.source };
}

/** A plugin that was just uninstalled here, while the other hosts have not been told yet. */
export function RemovalRows({
  plugin,
  removalAt,
  saving,
  onKeepElsewhere,
}: {
  plugin: PluginStatus;
  removalAt: number;
  saving: boolean;
  onKeepElsewhere: () => void;
}) {
  const resolveRemoval = useRpc(removalRpc);
  const { busy, run } = useAction();
  const pluginId = plugin.id;
  const name = plugin.name ?? pluginId;
  return (
    <>
      <SettingsRow
        label={name}
        hint={`Uninstalled here. The other hosts uninstall it at ${clock(removalAt, true)}, unless you install it again before that.`}
      />
      <SettingsAction
        label="↳ Remove everywhere"
        hint="Tells the other hosts without waiting."
        actionLabel="Remove now"
        disabled={busy || saving}
        onPress={() =>
          run(async () => {
            await resolveRemoval({ pluginId, action: "send" });
            return `${name} is removed on the other hosts`;
          })
        }
      />
      <SettingsAction
        label="↳ Only here"
        hint="The other hosts keep it. Turns syncing off for this plugin on this host."
        actionLabel="Keep elsewhere"
        disabled={busy || saving}
        onPress={onKeepElsewhere}
      />
      <SettingsAction
        label="↳ Undo"
        hint="Installs the synced version again, with its synced settings."
        actionLabel="Reinstall"
        disabled={busy || saving}
        onPress={() =>
          run(async () => {
            await resolveRemoval({ pluginId, action: "undo" });
            return `Installing ${name} again`;
          })
        }
      />
    </>
  );
}
