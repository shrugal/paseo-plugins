import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const FORWARDED_HEADERS = ["accept", "content-type"];
// glab applies these to every host, which would override its per-host login and could send a token
// meant for one GitLab to another.
const STRIPPED_ENV = ["GITLAB_TOKEN", "GITLAB_ACCESS_TOKEN", "OAUTH_TOKEN", "GITLAB_HOST", "GL_HOST"];
const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

function glabCommands() {
  const localAppData = process.env.LOCALAPPDATA;
  if (process.platform !== "win32" || !localAppData) return ["glab"];
  return ["glab", join(localAppData, "Programs", "glab", "glab.exe")];
}

export async function runGlab(args, options) {
  for (const command of glabCommands()) {
    try {
      return await spawnGlab(command, args, options);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  throw new Error("glab is not installed or not on the PATH of the Paseo daemon.");
}

function spawnGlab(command, args, { input, signal } = {}) {
  const env = { ...process.env, NO_COLOR: "1", GLAB_CHECK_UPDATE: "false" };
  for (const name of STRIPPED_ENV) delete env[name];
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env,
      signal: signal ?? AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout = [];
    const stderr = [];
    let size = 0;
    child.stdout.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) {
        child.kill();
        reject(new Error("The GitLab response is larger than 64 MB."));
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString("utf8") });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? undefined);
  });
}

export function parseGlabResponse(output) {
  let separator = output.indexOf("\r\n\r\n");
  let gap = 4;
  if (separator < 0) {
    separator = output.indexOf("\n\n");
    gap = 2;
  }
  const head = (separator < 0 ? output : output.subarray(0, separator)).toString("latin1");
  const lines = head.split(/\r?\n/);
  const status = /^HTTP\/[\d.]+ (\d{3})(?: (.*))?$/.exec(lines[0] ?? "");
  if (!status) return null;
  const headers = new Headers();
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(":");
    if (colon > 0) headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
  return {
    status: Number(status[1]),
    statusText: status[2] ?? "",
    headers,
    body: separator < 0 ? Buffer.alloc(0) : output.subarray(separator + gap),
  };
}

export function glabEndpoint(url) {
  if (url.protocol !== "https:") {
    throw new TypeError(`glab requests need an https GitLab address, not ${url.origin}.`);
  }
  if (url.pathname === "/api/graphql" || url.pathname === "/api/graphql/") {
    return "graphql";
  }
  if (!url.pathname.startsWith("/api/v4/")) {
    throw new TypeError(`Only GitLab API URLs go through glab, not ${url.pathname}.`);
  }
  return `${url.pathname.slice("/api/v4/".length)}${url.search}`;
}

function safeFilename(name) {
  const base = String(name || "")
    .split(/[\\/]/)
    .pop()
    .replace(/^\.+/, "")
    .replace(/[^\w.\- ]/g, "_");
  return base || "upload";
}

async function bodyArgs(body, scratch) {
  if (body === undefined || body === null) return { args: [] };
  if (typeof body === "string" || body instanceof Uint8Array) {
    return { args: ["--input", "-"], input: body };
  }
  if (body instanceof ArrayBuffer) {
    return { args: ["--input", "-"], input: Buffer.from(body) };
  }
  if (body instanceof FormData) {
    const args = [];
    let index = 0;
    for (const [key, value] of body.entries()) {
      if (typeof value === "string") {
        // glab reads `key=@path` as a local file to upload, so a value must never start with "@".
        if (value.startsWith("@")) throw new TypeError(`The form field ${key} cannot start with "@".`);
        args.push("--form", `${key}=${value}`);
        continue;
      }
      const folder = join(await scratch(), String(index++));
      await mkdir(folder);
      const file = join(folder, safeFilename(value.name));
      await writeFile(file, Buffer.from(await value.arrayBuffer()));
      args.push("--form", `${key}=@${file}`);
    }
    return { args };
  }
  throw new TypeError("This request body cannot be sent through glab.");
}

export function createGlabFetch({ run = runGlab } = {}) {
  return async function glabFetch(input, init = {}) {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const endpoint = glabEndpoint(url);
    const method = String(init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);
    const args = ["api", "--hostname", url.host, "--include", "--method", method];
    for (const name of FORWARDED_HEADERS) {
      const value = headers.get(name);
      if (value && !(name === "content-type" && init.body instanceof FormData)) {
        args.push("--header", `${name}: ${value}`);
      }
    }
    let dir = null;
    const scratch = async () => (dir ??= await mkdtemp(join(tmpdir(), "paseo-gitlab-")));
    try {
      const body = await bodyArgs(init.body, scratch);
      args.push(...body.args, "--", endpoint);
      const result = await run(args, { input: body.input, signal: init.signal ?? undefined });
      const parsed = parseGlabResponse(result.stdout);
      if (!parsed) {
        const message = result.stderr
          .replace(ANSI, "")
          .replace(/\s+/g, " ")
          .trim()
          .replace(/^ERROR\s+/, "");
        throw new TypeError(`glab could not reach ${url.host}: ${message || `exit code ${result.code}`}`);
      }
      return new Response(NULL_BODY_STATUS.has(parsed.status) ? null : parsed.body, {
        status: parsed.status,
        statusText: parsed.statusText,
        headers: parsed.headers,
      });
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  };
}

export function parseGlabAuthStatus(text) {
  const clean = String(text).replace(ANSI, "");
  const insecure = new Set(
    [...clean.matchAll(/API calls for (\S+) are made over (\w+) protocol/g)]
      .filter((match) => match[2].toLowerCase() !== "https")
      .map((match) => match[1].toLowerCase()),
  );
  const hosts = [];
  for (const match of clean.matchAll(/Logged in to (\S+) as /g)) {
    const host = match[1].toLowerCase();
    const origin = `https://${host}`;
    if (!insecure.has(host) && !hosts.includes(origin)) hosts.push(origin);
  }
  return hosts;
}

function glabProblem(output) {
  const detail = output
    .replace(ANSI, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^[a-z0-9.-]+$/i.test(line))
    .join(" ")
    .slice(0, 240);
  return detail ? `glab found no usable login: ${detail}` : "glab is not signed in to any GitLab.";
}

export async function listGlabHosts({ run = runGlab } = {}) {
  try {
    const result = await run(["auth", "status"], { signal: AbortSignal.timeout(15_000) });
    const output = `${result.stdout.toString("utf8")}\n${result.stderr}`;
    const hosts = parseGlabAuthStatus(output);
    return { hosts, error: hosts.length ? null : glabProblem(output) };
  } catch (error) {
    return { hosts: [], error: error instanceof Error ? error.message : String(error) };
  }
}
