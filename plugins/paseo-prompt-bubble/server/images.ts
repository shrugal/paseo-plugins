import { readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, isAbsolute, join, relative, sep } from "node:path";

const MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
};

/** Larger images are not previewed: they would travel to the app as one base64 string. */
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

/** Where the daemon keeps the images pasted into prompts. */
export function uploadsRoot(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.PASEO_HOME || join(homedir(), ".paseo"), "uploads");
}

export interface ReadImageOptions {
  root?: string;
  maxBytes?: number;
}

/**
 * Reads an image that was pasted into a prompt. Only image files inside the uploads folder are
 * served, after resolving symbolic links, so the RPC cannot read anything else on the machine.
 */
export async function readPromptImage(
  path: string,
  { root = uploadsRoot(), maxBytes = MAX_IMAGE_BYTES }: ReadImageOptions = {},
): Promise<{ dataUri: string }> {
  if (!isAbsolute(path)) throw new Error("The image path must be absolute.");
  const [realRoot, realFile] = await Promise.all([realpath(root), realpath(path)]);
  const inside = relative(realRoot, realFile);
  if (!inside || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw new Error("Only images uploaded to Paseo can be shown.");
  }
  const mimeType = MIME_TYPES[extname(realFile).toLowerCase()];
  if (!mimeType) throw new Error("This file type is not shown as an image.");
  const info = await stat(realFile);
  if (!info.isFile()) throw new Error("The image is not a file.");
  if (info.size > maxBytes) throw new Error("The image is too large to preview.");
  const bytes = await readFile(realFile);
  return { dataUri: `data:${mimeType};base64,${bytes.toString("base64")}` };
}
