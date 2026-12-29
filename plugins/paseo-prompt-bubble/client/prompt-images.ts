import type { PromptImage } from "../shared/contract";

/** The part of a timeline page the lookup reads. */
export interface TimelinePage {
  entries: readonly {
    item: {
      type: string;
      messageId?: string;
      clientMessageId?: string;
      images?: readonly PromptImage[];
    };
  }[];
}

/** Pages one lookup reads at most. The prompt was sent from this device, so it is near the end. */
const MAX_PAGES = 10;

/**
 * Finds the stored images of a prompt, walking the timeline back from its end. Paseo lists an image
 * without its path on the device that sent it, until that device loads the history again.
 * Returns null when the prompt is not stored yet.
 */
export async function findPromptImages(
  pages: AsyncIterable<TimelinePage>,
  ids: readonly string[],
): Promise<PromptImage[] | null> {
  let read = 0;
  for await (const { entries } of pages) {
    for (const { item } of entries) {
      if (item.type !== "user_message") continue;
      if (!ids.some((id) => id === item.messageId || id === item.clientMessageId)) continue;
      return (item.images ?? []).map(({ id, fileName, mimeType, path }) => ({
        id,
        fileName,
        mimeType,
        path,
      }));
    }
    if (++read >= MAX_PAGES) break;
  }
  return null;
}
