import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  exchangeRpc,
  feedSubscription,
  publishRpc,
  pushRpc,
  statusSubscription,
  syncNowRpc,
} from "./shared/contract";
import { syncSettings } from "./shared/settings";
import type { Entry } from "./server/entries";
import { SyncRuntime } from "./server/runtime";

export default function contribute(server: PluginServerContext): PluginCleanup {
  const runtime = new SyncRuntime(server.registerSettings(syncSettings));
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
  runtime.start();
  return () => runtime.stop();
}
