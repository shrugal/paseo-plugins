import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";

const CONFIG_DIR = path.join(os.homedir(), ".config", "gitlab-router");
const CONFIG_FILE = path.join(CONFIG_DIR, "config.json");
const DEFAULT_HOST = "https://gitlab.com";
const AUTH_METHODS = new Set(["token", "glab"]);

export function getConfigPath() {
  return CONFIG_FILE;
}

export function ensureConfigDir() {
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
}

/** Where the plugin UI keeps its accounts and, off macOS, its tokens (see server/state.ts). */
function pluginStateDir() {
  const base = process.env.XDG_STATE_HOME?.trim() || path.join(os.homedir(), ".local", "state");
  return path.join(base, "paseo-gitlab");
}

function readJson(file) {
  let content;
  try {
    content = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return undefined;
    throw err;
  }
  try {
    return JSON.parse(content);
  } catch (err) {
    throw new Error(`${file} is not valid JSON: ${err.message}`);
  }
}

/** The hosts the plugin UI saved a token for, which of them is active, and whether glab logins are used. */
function pluginAccounts() {
  const accounts = readJson(path.join(pluginStateDir(), "config.json"));
  if (!accounts) return { hosts: [], active: null, useGlab: false };
  const hosts = Array.isArray(accounts.hosts)
    ? accounts.hosts.filter((host) => typeof host === "string")
    : typeof accounts.host === "string"
      ? [accounts.host]
      : [];
  const active =
    typeof accounts.active === "string" && hosts.includes(accounts.active)
      ? accounts.active
      : (hosts[0] ?? null);
  return { hosts, active, useGlab: accounts.useGlab === true };
}

/** glab's default host, read from its config without a network call. */
function glabDefaultHost() {
  try {
    return execFileSync("glab", ["config", "get", "host"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim();
  } catch {
    return null;
  }
}

function checkAuthMethod(method) {
  if (method !== null && !AUTH_METHODS.has(method)) {
    throw new Error(`auth must be "token" or "glab", not "${method}".`);
  }
  return method;
}

/** Only https hosts: the token travels in every request. Returns the origin. */
export function normalizeHost(input) {
  const raw = String(input).trim();
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new Error(`"${raw}" is not a valid GitLab address.`);
  }
  if (url.protocol !== "https:") {
    throw new Error(`The GitLab address must use https:// (got ${url.protocol}//${url.host}).`);
  }
  return url.origin;
}

function getTokenFromKeychain(account) {
  if (process.platform !== "darwin") return null;
  try {
    const token = execFileSync(
      "security",
      ["find-generic-password", "-a", account, "-s", "paseo-gitlab", "-w"],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 3000,
      },
    ).trim();
    return token || null;
  } catch (err) {
    // security exits with 44 when the Keychain holds no such item.
    if (err.status === 44) return null;
    throw new Error(`Could not read the GitLab token from the Keychain: ${err.message}`);
  }
}

/** The token file the plugin UI writes off macOS (see fileStore in server/secrets.ts). */
function getTokenFromPluginFile(account) {
  const file = path.join(pluginStateDir(), `token-${account.replace(/[^A-Za-z0-9.-]/g, "_")}`);
  try {
    return fs.readFileSync(file, "utf8").trim() || null;
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

/**
 * Precedence for each value: environment variable, then ~/.config/gitlab-router/config.json, then
 * the account the plugin UI is connected to, then glab's default host when "Use glab CLI logins" is
 * on. `auth` (GITLAB_AUTH or config.json) picks token or glab explicitly; without it a token from
 * GITLAB_TOKEN or config.json wins, then a token saved in the plugin UI, then glab if the option is on.
 * An invalid host or auth does not throw here; it is reported as `configError` and every API request
 * fails with it.
 */
export function loadConfig() {
  const fileConfig = readJson(CONFIG_FILE) ?? {};
  const plugin = pluginAccounts();

  let host = DEFAULT_HOST;
  let configError = null;
  let method = null;
  try {
    host = normalizeHost(
      process.env.GITLAB_HOST ||
        fileConfig.host ||
        plugin.active ||
        (plugin.useGlab ? glabDefaultHost() : null) ||
        DEFAULT_HOST,
    );
    method = checkAuthMethod(process.env.GITLAB_AUTH || fileConfig.auth || null);
  } catch (err) {
    configError = err.message;
  }

  let auth = "token";
  let token = null;
  if (!configError) {
    const explicitToken = process.env.GITLAB_TOKEN || fileConfig.token;
    if (
      method === "glab" ||
      (method === null && !explicitToken && plugin.useGlab && !plugin.hosts.includes(host))
    ) {
      auth = "glab";
    } else {
      const account = new URL(host).host;
      token = explicitToken || getTokenFromKeychain(account) || getTokenFromPluginFile(account) || null;
    }
  }

  return {
    ...fileConfig,
    host,
    auth,
    token,
    configError,
    defaultProjectId: process.env.GITLAB_PROJECT_ID
      ? Number(process.env.GITLAB_PROJECT_ID)
      : fileConfig.defaultProjectId || null,
    coordinatorAgentId: fileConfig.coordinatorAgentId || null,
    paseoBin: process.env.PASEO_BIN || fileConfig.paseoBin || "paseo",
    pollIntervalSeconds: fileConfig.pollIntervalSeconds || 120,
  };
}

/** A copy of a config that is safe to print. */
export function redactConfig(config) {
  return { ...config, token: config.token ? "<redacted>" : null };
}

export function saveConfig(updates) {
  ensureConfigDir();
  const current = readJson(CONFIG_FILE) ?? {};
  const merged = { ...current, ...updates };
  if (typeof merged.host === "string") merged.host = normalizeHost(merged.host);
  if (merged.auth !== undefined) checkAuthMethod(merged.auth);
  const temporary = `${CONFIG_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(merged, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(temporary, CONFIG_FILE);
  return merged;
}
