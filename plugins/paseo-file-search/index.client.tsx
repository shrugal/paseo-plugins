import type { PluginClientContext } from "@getpaseo/plugin/client";
import { requestFocus, selectedText } from "./client/focus";
import { SearchPanel } from "./client/panel";

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addWorkspacePanel({
      id: "search",
      title: "Search",
      icon: "Search",
      locations: ["explorer"],
      Component: SearchPanel,
    }),
    client.addAction({
      id: "find",
      title: "Find in files",
      icon: "Search",
      context: "workspace",
      run({ workspace, workspaceLayout }) {
        requestFocus(workspace.id, selectedText(globalThis.getSelection?.()));
        workspaceLayout.open({ panelId: "search" }, { placement: { type: "explorer" } });
        workspaceLayout.explorer.show();
      },
    }),
    // Paseo binds the same keys to "Toggle focus mode" and wins a tie with a plugin's default, so this
    // fires once the user sets it or moves focus mode in Settings > Shortcuts. Mod is Cmd on macOS.
    client.addKeybinding({ action: "find", combo: "Mod+Shift+F" }),
    client.addCommandCenterItem({
      id: "find",
      action: "find",
      keywords: ["search", "grep", "text", "files"],
    }),
  ];
  return () => {
    for (const cleanup of cleanups.reverse()) cleanup();
  };
}
