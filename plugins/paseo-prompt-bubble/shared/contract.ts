import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const PROMPT_BUBBLE_KIND = "prompt-bubble";
export const PROMPT_BUBBLE_VERSION = 1;

export const promptImageSchema = z.object({
  id: z.string(),
  fileName: z.string(),
  mimeType: z.string(),
  /** Empty on the device that sent the image, until it loads the chat's history again. */
  path: z.string(),
});

/** The data of one prompt row: the prompt as the user wrote it, the images they pasted and who they are. */
export const promptBubbleSchema = z.object({
  text: z.string(),
  images: z.array(promptImageSchema),
  /** Set once the daemon has stored the prompt. */
  messageId: z.string().optional(),
  clientMessageId: z.string().optional(),
  author: z.object({ accountId: z.string(), label: z.string() }).optional(),
});

export type PromptImage = z.infer<typeof promptImageSchema>;
export type PromptBubbleData = z.infer<typeof promptBubbleSchema>;
export type PromptAuthor = NonNullable<PromptBubbleData["author"]>;

/** Reads an image the user pasted into a prompt, from the daemon's uploads folder. */
export const readPromptImageRpc = defineRpc({
  name: "image.read",
  // The permission reading a chat needs, so everyone who sees a prompt sees its images.
  permissions: ["workspace.read"],
  input: z.object({ path: z.string().min(1) }),
  output: z.object({ dataUri: z.string() }),
});
