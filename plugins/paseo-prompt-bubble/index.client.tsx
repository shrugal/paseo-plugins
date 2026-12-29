import type { PluginClientContext } from "@getpaseo/plugin/client";
import { PromptBubble } from "./client/bubble";
import { forgetExpandedPrompts } from "./client/collapse";
import { toPromptBubble } from "./client/transform";
import { PROMPT_BUBBLE_KIND, PROMPT_BUBBLE_VERSION, promptBubbleSchema } from "./shared/contract";

export default function contribute(client: PluginClientContext) {
  client.addTimelineTransformer({
    id: "prompt-bubble",
    query: { itemType: "user_message" },
    transform: ({ item }) => toPromptBubble(item),
  });
  client.addTimelineRenderer({
    kind: PROMPT_BUBBLE_KIND,
    version: PROMPT_BUBBLE_VERSION,
    schema: promptBubbleSchema,
    Component: PromptBubble,
  });
  return forgetExpandedPrompts;
}
