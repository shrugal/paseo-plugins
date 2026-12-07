import type { PluginTimelineTransformResult } from "@getpaseo/plugin";
import type { PluginTimelineTransformerContribution } from "@getpaseo/plugin/client";
import {
  PROMPT_BUBBLE_KIND,
  PROMPT_BUBBLE_VERSION,
  type PromptBubbleData,
  type PromptImage,
} from "../shared/contract";

/**
 * A prompt as Paseo hands it to a timeline transformer. Paseo 0.19.2 passes only the text and the
 * ids and leaves out `images`, although the daemon stores them; the bubble then looks them up by id.
 */
export type UserMessageItem = Parameters<
  PluginTimelineTransformerContribution<"user_message">["transform"]
>[0]["item"];

/** Every field this bubble knows how to draw, or deliberately ignores. */
const KNOWN_FIELDS = new Set(["type", "text", "messageId", "clientMessageId", "images"]);

/**
 * Claims a prompt for the plugin's bubble. A prompt that carries something the bubble cannot draw,
 * such as an attachment from a newer Paseo or an image without a file on the daemon, stays with
 * Paseo's own bubble.
 */
export function toPromptBubble(item: UserMessageItem): PluginTimelineTransformResult | undefined {
  for (const [key, value] of Object.entries(item)) {
    if (!KNOWN_FIELDS.has(key) && !isEmpty(value)) return undefined;
  }
  const images: PromptImage[] = [];
  for (const image of item.images ?? []) {
    if (!image.path || !image.mimeType.startsWith("image/")) return undefined;
    images.push({ id: image.id, fileName: image.fileName, mimeType: image.mimeType, path: image.path });
  }
  if (!item.text.trim() && images.length === 0) return undefined;
  const messageId = item.messageId ?? item.clientMessageId;
  const data: PromptBubbleData = messageId
    ? { text: item.text, images, messageId }
    : { text: item.text, images };
  return {
    items: [{ type: "plugin", kind: PROMPT_BUBBLE_KIND, version: PROMPT_BUBBLE_VERSION, data }],
  };
}

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || (Array.isArray(value) && value.length === 0);
}
