import type { PluginClientContext, PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { highlightLines, searchStream } from "./shared/contract";
import { colorScheme } from "./client/colors";
import { requestFocus, selectedText } from "./client/focus";
import { MARK_ALPHA, SearchPanel } from "./client/panel";
import { SearchSession, Sessions } from "./client/session";
import { forgetClicks, rememberClick } from "./client/source";
import { WordHighlights } from "./client/word-highlights";
import { disarmWordSearch, wordSearch } from "./client/word-search";

/** The page's background as a scheme, for a word search that starts before a Search tab rendered. */
function pageScheme(): "light" | "dark" {
  if (typeof document === "undefined" || !document.body) return "dark";
  return colorScheme(getComputedStyle(document.body).backgroundColor);
}

export default function contribute(client: PluginClientContext) {
  const sessions = new Sessions(
    (workspaceId, registry) =>
      new SearchSession({
        workspaceId,
        subscribe(input, onEvent, onFailed) {
          const handle = client.subscribe(searchStream, input, onEvent, {
            onClosed: ({ error }) => error && onFailed(error),
          });
          handle.ready.catch(onFailed);
          return () => handle();
        },
        fetchTokens: (path, lines, theme, scheme) =>
          client.rpc(highlightLines, { workspaceId, path, lines, theme, scheme }),
        scheme: () => registry.scheme ?? pageScheme(),
      }),
  );
  const highlights = new WordHighlights(() => sessions.markColor ?? `rgba(234, 179, 8, ${MARK_ALPHA})`);
  // A diff has no caret; the word search keys use the last click on its code instead.
  const listening = typeof document !== "undefined";
  if (listening) document.addEventListener("pointerdown", rememberClick, true);

  function Panel(props: PluginWorkspacePanelProps) {
    return <SearchPanel {...props} sessions={sessions} />;
  }

  const cleanups = [
    client.addWorkspacePanel({
      id: "search",
      title: "Search",
      icon: "Search",
      locations: ["explorer"],
      Component: Panel,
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
    // Paseo gives these keys to dictation and voice mode while an agent's message field has the
    // focus; elsewhere, as in a file or a diff, they reach these actions.
    client.addAction({
      id: "word.next",
      title: "Select the word under the cursor, then its next match",
      icon: "TextSearch",
      context: "workspace",
      run: (context) => wordSearch(context, sessions, highlights, 1),
    }),
    client.addKeybinding({ action: "word.next", combo: "Mod+D" }),
    client.addCommandCenterItem({
      id: "word-next",
      action: "word.next",
      keywords: ["find", "occurrence", "word"],
    }),
    client.addAction({
      id: "word.previous",
      title: "Select the word under the cursor, then its previous match",
      icon: "TextSearch",
      context: "workspace",
      run: (context) => wordSearch(context, sessions, highlights, -1),
    }),
    client.addKeybinding({ action: "word.previous", combo: "Mod+Shift+D" }),
    client.addCommandCenterItem({
      id: "word-previous",
      action: "word.previous",
      keywords: ["find", "occurrence", "word"],
    }),
  ];
  return () => {
    for (const cleanup of cleanups.reverse()) cleanup();
    if (listening) document.removeEventListener("pointerdown", rememberClick, true);
    forgetClicks();
    disarmWordSearch();
    highlights.dispose();
    sessions.dispose();
  };
}
