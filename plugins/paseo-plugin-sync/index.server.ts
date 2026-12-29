import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  exchangeRpc,
  feedSubscription,
  hostAddRpc,
  hostRemoveRpc,
  hostUpdateRpc,
  leaveFolderRpc,
  pairingLinkRpc,
  publishRpc,
  pushRpc,
  removalRpc,
  statusSubscription,
  syncNowRpc,
  useFolderRpc,
} from "./shared/contract";
import { syncSettings } from "./shared/settings";
import type { Entry } from "./server/entries";
import { SyncRuntime } from "./server/runtime";

export default function contribute(server: PluginServerContext): PluginCleanup {
  const runtime = new SyncRuntime({
    settings: server.registerSettings(syncSettings),
    self: { serverId: server.host.id, label: server.host.label },
    dataDir: server.dataDir,
  });
  server.handle(exchangeRpc, (input) => runtime.exchange(input));
  server.handle(pushRpc, (input) => runtime.push({ from: input.from, entries: input.entries as Entry[] }));
  server.handle(feedSubscription, (input, context) => {
    runtime.feed(input.from, (event) => context.push(event), context.signal);
  });
  server.handle(statusSubscription, (_input, context) => {
    const stop = runtime.watchStatus((status) => void context.push(status).catch(() => undefined));
    context.signal.addEventListener("abort", stop, { once: true });
  });
  server.handle(publishRpc, async () => ({ published: await runtime.publishAll() }));
  server.handle(syncNowRpc, async () => {
    await runtime.syncNow();
    return { ok: true as const };
  });
  server.handle(useFolderRpc, async ({ pluginId, folder }) => {
    await runtime.useFolder(pluginId, folder);
    return { ok: true as const };
  });
  server.handle(leaveFolderRpc, async ({ pluginId }) => {
    await runtime.leaveFolder(pluginId);
    return { ok: true as const };
  });
  server.handle(removalRpc, async ({ pluginId, action }) => {
    await runtime.resolveRemoval(pluginId, action);
    return { ok: true as const };
  });
  server.handle(hostAddRpc, async (input) => ({
    registrationId: await runtime.addHost({
      connection: input.connection,
      ...(input.label ? { label: input.label } : {}),
    }),
  }));
  server.handle(hostUpdateRpc, async ({ registrationId, label, enabled }) => {
    await runtime.updateHost(registrationId, {
      ...(label !== undefined ? { label: label || null } : {}),
      ...(enabled !== undefined ? { enabled } : {}),
    });
    return { ok: true as const };
  });
  server.handle(hostRemoveRpc, async ({ registrationId }) => {
    await runtime.removeHost(registrationId);
    return { ok: true as const };
  });
  server.handle(pairingLinkRpc, () => runtime.pairingLink());
  runtime.start();
  return () => runtime.stop();
}
