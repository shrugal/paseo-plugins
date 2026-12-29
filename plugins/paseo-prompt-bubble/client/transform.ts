import type { PluginTimelineTransformResult } from "@getpaseo/plugin";
import type { PluginTimelineTransformerContribution } from "@getpaseo/plugin/client";
import {
  PROMPT_BUBBLE_KIND,
  PROMPT_BUBBLE_VERSION,
  type PromptBubbleData,
  type PromptImage,
} from "../shared/contract";

/** A prompt as Paseo hands it to a timeline transformer. */
export type UserMessageItem = Parameters<
  PluginTimelineTransformerContribution<"user_message">["transform"]
>[0]["item"];

/** Every field this bubble knows how to draw, or deliberately ignores. */
const KNOWN_FIELDS = new Set(["type", "text", "messageId", "clientMessageId", "images", "author"]);

/** What Paseo wraps around a dictated voice prompt. Its own bubble hides the wrapper too. */
const SPOKEN_INPUT =
  /^\s*<spoken-input>([\s\S]*?)<\/spoken-input>(?:\s*<instruction>This message was spoken by the user\.[\s\S]*?<\/instruction>)?\s*$/;

/**
 * Claims a prompt for the plugin's bubble. A prompt that carries something the bubble cannot draw,
 * such as a field from a newer Paseo or an upload that is not an image, stays with Paseo's own bubble.
 */
export function toPromptBubble(item: UserMessageItem): PluginTimelineTransformResult | undefined {
  for (const [key, value] of Object.entries(item)) {
    if (!KNOWN_FIELDS.has(key) && !isEmpty(value)) return undefined;
  }
  const images: PromptImage[] = [];
  for (const image of item.images ?? []) {
    if (!image.mimeType.startsWith("image/")) return undefined;
    images.push({ id: image.id, fileName: image.fileName, mimeType: image.mimeType, path: image.path });
  }
  const text = SPOKEN_INPUT.exec(item.text)?.[1].trim() ?? item.text;
  if (!text.trim() && images.length === 0) return undefined;
  const data: PromptBubbleData = { text, images };
  if (item.messageId) data.messageId = item.messageId;
  if (item.clientMessageId) data.clientMessageId = item.clientMessageId;
  if (item.author) data.author = { accountId: item.author.accountId, label: item.author.label };
  return {
    items: [{ type: "plugin", kind: PROMPT_BUBBLE_KIND, version: PROMPT_BUBBLE_VERSION, data }],
  };
}

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || (Array.isArray(value) && value.length === 0);
}
