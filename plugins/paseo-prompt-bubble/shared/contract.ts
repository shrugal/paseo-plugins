import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const PROMPT_BUBBLE_KIND = "prompt-bubble";
export const PROMPT_BUBBLE_VERSION = 1;

export const promptImageSchema = z.object({
  id: z.string(),
  fileName: z.string(),
  mimeType: z.string(),
  path: z.string(),
});

/** The data of one prompt row: the prompt as the user wrote it and the images they pasted. */
export const promptBubbleSchema = z.object({
  text: z.string(),
  images: z.array(promptImageSchema),
});

export type PromptImage = z.infer<typeof promptImageSchema>;
export type PromptBubbleData = z.infer<typeof promptBubbleSchema>;

/** Reads an image the user pasted into a prompt, from the daemon's uploads folder. */
export const readPromptImageRpc = defineRpc({
  name: "image.read",
  input: z.object({ path: z.string().min(1) }),
  output: z.object({ dataUri: z.string() }),
});
