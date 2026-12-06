import type { PluginClientContext } from "@getpaseo/plugin/client";
import { SyncSettings } from "./client/settings";
import { PLUGIN_ID } from "./shared/contract";

export default function contribute(client: PluginClientContext) {
  return client.addSettingsScreen({
    id: PLUGIN_ID,
    title: "Plugin sync",
    icon: "RefreshCw",
    Component: SyncSettings,
  });
}
