import { useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsInput, SettingsRow, useToast } from "@getpaseo/plugin/client/ui";
import React, { useState } from "react";
import { leaveFolderRpc, PLUGIN_ID, removalRpc, useFolderRpc, type PluginStatus } from "../shared/contract";
import { clock, errorText } from "./styles";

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

/** Where a plugin runs from, with the switch to a local folder and back. */
export function SourceRows({ plugin }: { plugin: PluginStatus }) {
  const switchToFolder = useRpc(useFolderRpc);
  const leaveFolder = useRpc(leaveFolderRpc);
  const { busy, run } = useAction();
  const [editing, setEditing] = useState(false);
  const [folder, setFolder] = useState("");
  if (!plugin.installed) return null;
  const pluginId = plugin.id;
  const name = plugin.name ?? pluginId;
  const local = plugin.mode === "local";
  const restart = pluginId === PLUGIN_ID ? " Plugin sync restarts to do this." : "";

  return (
    <>
      {editing ? (
        <>
          <SettingsInput
            label="↳ Folder"
            hint="Full path on this host to the folder with the plugin's paseo-plugin.json."
            initialValue={folder}
            placeholder="/path/to/plugin"
            disabled={busy}
            onChangeText={setFolder}
          />
          <SettingsAction
            label="↳ Run from this folder"
            hint={`Only on this host. Other hosts keep their version, and settings stay.${restart}`}
            actionLabel="Use folder"
            disabled={busy || !folder.trim()}
            onPress={() =>
              run(async () => {
                await switchToFolder({ pluginId, folder });
                setEditing(false);
                return `${name} runs from the folder`;
              })
            }
          />
          <SettingsAction
            label="↳ Keep the current source"
            actionLabel="Cancel"
            disabled={busy}
            onPress={() => setEditing(false)}
          />
        </>
      ) : (
        <SettingsAction
          label="↳ Source"
          hint={plugin.source ?? undefined}
          actionLabel={local ? "Change folder…" : "Use local folder…"}
          disabled={busy}
          onPress={() => {
            setFolder(plugin.folder ?? "");
            setEditing(true);
          }}
        />
      )}
      {plugin.restore && !editing ? (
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
              return `${name} no longer runs from the folder`;
            })
          }
        />
      ) : null}
    </>
  );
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
