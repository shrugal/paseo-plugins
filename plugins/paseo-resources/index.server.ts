import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  containerSizesRpc,
  dockerActionRpc,
  signalProcessRpc,
  snapshotRpc,
  summaryRpc,
} from "./shared/contracts";
import { deletedFolder, runningProjectWarnings, type ArchiveWorkspace } from "./server/archive";
import { cachedSource } from "./server/cache";
import { dockerAction, dockerSources, runningComposeContainers } from "./server/docker";
import { startSampler, summary, systemSnapshot } from "./server/system";

// The client gives up on a request after 60 s. A Docker action that takes longer (a big build
// cache prune) keeps running and is answered with this; the screen catches up when it's done.
const ACTION_REPLY_MS = 45_000;

async function allWorkspaces(paseo: PluginServerContext["paseo"]): Promise<ArchiveWorkspace[]> {
  const all: ArchiveWorkspace[] = [];
  let cursor: string | undefined;
  do {
    const page = await paseo.workspaces.list({ includeBackground: true, page: { limit: 200, cursor } });
    all.push(...page.entries);
    cursor = page.pageInfo.nextCursor ?? undefined;
  } while (cursor);
  return all;
}

export default function contribute(server: PluginServerContext) {
  const stopSampler = startSampler();
  // `top` (process memory on macOS, recent CPU on Linux) takes about a second: refresh every 5 s at most
  const system = cachedSource("System", systemSnapshot, { maxAgeMs: 5_000 });
  const docker = dockerSources();

  server.handle(summaryRpc, () => summary());
  server.handle(snapshotRpc, async (_input, { account }) => {
    const [s, d] = await Promise.all([system.get(), docker.snapshot()]);
    if (!s) throw new Error(system.status().error ?? "No reading yet");
    return { ...s, docker: d, canChange: account.permissions.includes("daemon.manage") };
  });
  server.handle(dockerActionRpc, async (input) => {
    const done = dockerAction(input).then(async (result) => {
      await docker.reload(input, 5_000);
      return result;
    });
    // the reply below may already have gone out when a slow action fails
    done.catch((error) => console.error("docker action failed:", error));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const slow = new Promise<{ message: string }>((resolve) => {
      timer = setTimeout(
        () => resolve({ message: "Still running; the numbers update when it's done" }),
        ACTION_REPLY_MS,
      );
    });
    try {
      return await Promise.race([done, slow]);
    } finally {
      clearTimeout(timer);
    }
  });
  server.handle(containerSizesRpc, () => docker.calculateSizes(ACTION_REPLY_MS));
  server.handle(signalProcessRpc, async ({ pid, signal }) => {
    if (pid === process.pid || pid === process.ppid)
      throw new Error("That's the Paseo daemon; restart it instead");
    try {
      process.kill(pid, signal);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EPERM") throw new Error(`Not allowed: ${pid} belongs to another user`);
      if (code === "ESRCH") throw new Error(`${pid} already exited`);
      throw error;
    }
    await system.reload(5_000);
    return { message: `Sent ${signal} to ${pid}` };
  });
  // Containers outlive the worktree they were started from, and then nothing in Paseo points to them.
  server.addHook("workspace.archive.before", async ({ workspace }) => {
    try {
      const folder = deletedFolder(workspace.id, await allWorkspaces(server.paseo));
      if (!folder) return;
      return { warnings: runningProjectWarnings(folder, await runningComposeContainers()) };
    } catch (error) {
      // an error here would hold up the archive, which a host without Docker shouldn't have to confirm
      console.error("archive check failed:", error);
    }
  });
  return () => stopSampler();
}
