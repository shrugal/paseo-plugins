export interface GlabResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
}

export type GlabRunner = (
  args: string[],
  options?: { input?: string | Uint8Array; signal?: AbortSignal },
) => Promise<GlabResult>;

export declare const runGlab: GlabRunner;

export declare function parseGlabResponse(
  output: Buffer,
): { status: number; statusText: string; headers: Headers; body: Buffer } | null;

export declare function glabEndpoint(url: URL): string;

export declare function createGlabFetch(options?: { run?: GlabRunner }): typeof fetch;
