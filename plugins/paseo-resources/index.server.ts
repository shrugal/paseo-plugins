import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  containerSizesRpc,
  dockerActionRpc,
  signalProcessRpc,
  snapshotRpc,
  summaryRpc,
} from "./shared/contracts";
import { cachedSource } from "./server/cache";
import { dockerAction, dockerSources } from "./server/docker";
import { startSampler, summary, systemSnapshot } from "./server/system";

// The client gives up on a request after 60 s. A Docker action that takes longer (a big build
// cache prune) keeps running and is answered with this; the screen catches up when it's done.
const ACTION_REPLY_MS = 45_000;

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
  return () => stopSampler();
}
