import type { Connection, Fetch } from "./gitlab";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;

export function imageTypeOf(bytes: Uint8Array): string | null {
  const starts = (...signature: number[]) => signature.every((byte, index) => bytes[index] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47)) {
    return "image/png";
  }
  if (starts(0xff, 0xd8, 0xff)) {
    return "image/jpeg";
  }
  if (starts(0x47, 0x49, 0x46, 0x38)) {
    return "image/gif";
  }
  if (
    starts(0x52, 0x49, 0x46, 0x46) &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

/** An upload filename as one encoded path segment, or null if it would escape the uploads path. */
function uploadFilename(raw: string): string | null {
  let name: string;
  try {
    name = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\\")) {
    return null;
  }
  return encodeURIComponent(name);
}

/** Reads at most `limit` bytes of a body; null if it is larger. */
export async function readLimited(response: Response, limit: number): Promise<Buffer | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel();
    return null;
  }
  if (!response.body) {
    return Buffer.alloc(0);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export function uploadApiPath(src: string, host: string): string | null {
  let url: URL;
  try {
    url = new URL(src, host);
  } catch {
    return null;
  }
  if (url.origin !== host) {
    return null;
  }
  const byId = url.pathname.match(/^\/-\/project\/(\d+)\/uploads\/([0-9a-f]{16,64})\/([^/]+)$/);
  if (byId) {
    const name = uploadFilename(byId[3]!);
    return name ? `/projects/${byId[1]}/uploads/${byId[2]}/${name}` : null;
  }
  const byPath = url.pathname.match(/^\/(.+?)\/uploads\/([0-9a-f]{16,64})\/([^/]+)$/);
  if (byPath && !byPath[1]!.startsWith("-/")) {
    const name = uploadFilename(byPath[3]!);
    return name ? `/projects/${encodeURIComponent(byPath[1]!)}/uploads/${byPath[2]}/${name}` : null;
  }
  return null;
}

export async function fetchImage(
  connection: Connection,
  src: string,
  fetchImpl: Fetch = fetch,
): Promise<string | null> {
  const path = uploadApiPath(src, connection.host);
  if (!path) {
    return null;
  }
  const response = await fetchImpl(`${connection.host}/api/v4${path}`, {
    headers: { Authorization: `Bearer ${connection.token}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`GitLab returned ${response.status} for the image ${src}.`);
  }
  const bytes = await readLimited(response, MAX_IMAGE_BYTES);
  const type = bytes ? imageTypeOf(bytes) : null;
  if (!bytes || !type) {
    return null;
  }
  return `data:${type};base64,${bytes.toString("base64")}`;
}
