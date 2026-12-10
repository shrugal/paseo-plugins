import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { highlightLines, searchStream } from "./shared/contract";
import { search, SearchError } from "./server/grep";
import { clearHighlightCache, highlight } from "./server/highlight";

// Paseo resolves even type imports when it builds a plugin, and an install from Git has no dev
// dependencies, so the daemon API's type comes through the SDK, which Paseo provides.
async function workspaceDirectory(
  paseo: PluginHandlerContext["paseo"],
  workspaceId: string,
): Promise<string> {
  const workspace = await paseo.workspaces.ref(workspaceId).refresh();
  if (!workspace) throw new SearchError("This workspace is not available on the host.");
  return workspace.workspaceDirectory;
}

export default function contribute(server: PluginServerContext) {
  server.handle(searchStream, async ({ workspaceId, run: _run, ...options }, { paseo, push, signal }) => {
    const started = Date.now();
    await push({ type: "start" });
    try {
      const directory = await workspaceDirectory(paseo, workspaceId);
      const { truncated } = await search({
        directory,
        options,
        signal,
        onFiles: (files) => push({ type: "files", files }),
      });
      if (!signal.aborted) await push({ type: "done", truncated, ms: Date.now() - started });
    } catch (error) {
      if (signal.aborted) return;
      const message = error instanceof SearchError ? error.message : `Search failed: ${String(error)}`;
      await push({ type: "error", message });
    }
  });

  server.handle(highlightLines, async ({ workspaceId, ...input }, { paseo }) =>
    highlight(await workspaceDirectory(paseo, workspaceId), input),
  );

  return () => clearHighlightCache();
}
