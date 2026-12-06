import type { PluginTimelineTransformResult } from "@getpaseo/plugin";
import { PROMPT_BUBBLE_KIND, PROMPT_BUBBLE_VERSION, type PromptImage } from "../shared/contract";

/** A prompt as Paseo 0.19 stores it in an agent's timeline. */
export interface UserMessageItem {
  type: "user_message";
  text: string;
  messageId?: string;
  clientMessageId?: string;
  images?: readonly { id: string; fileName: string; mimeType: string; path: string }[];
}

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
  return {
    items: [
      {
        type: "plugin",
        kind: PROMPT_BUBBLE_KIND,
        version: PROMPT_BUBBLE_VERSION,
        data: { text: item.text, images },
      },
    ],
  };
}

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || (Array.isArray(value) && value.length === 0);
}
