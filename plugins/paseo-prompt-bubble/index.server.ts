import type { PluginServerContext } from "@getpaseo/plugin/server";
import { readPromptImage } from "./server/images";
import { PromptImageIndex, type ReadTimeline, type TimelinePage } from "./server/prompt-images";
import { promptImagesRpc, readPromptImageRpc } from "./shared/contract";

export default function contribute(server: PluginServerContext) {
  const index = new PromptImageIndex();
  server.handle(readPromptImageRpc, ({ path }) => readPromptImage(path));
  server.handle(promptImagesRpc, ({ agentId, messageId }, { paseo }) => {
    const read: ReadTimeline = async (id, request) => {
      const page: TimelinePage = await paseo.agents
        .ref(id)
        .timeline.refetch({ ...request, projection: "projected" });
      return page;
    };
    return index.lookup(read, agentId, messageId);
  });
  return () => index.clear();
}
