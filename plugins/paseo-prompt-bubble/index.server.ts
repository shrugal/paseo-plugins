import type { PluginServerContext } from "@getpaseo/plugin/server";
import { readPromptImage } from "./server/images";
import { readPromptImageRpc } from "./shared/contract";

export default function contribute(server: PluginServerContext) {
  server.handle(readPromptImageRpc, ({ path }) => readPromptImage(path));
  return () => {};
}
