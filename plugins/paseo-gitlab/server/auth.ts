import type { AuthStatus } from "../shared/contract";
import { listAccounts } from "./accounts";
import { createGlabFetch } from "./glab.js";
import { GitLabError, rest, type Connection, type Fetch } from "./gitlab";
import { defaultSecretStore, type SecretStore } from "./secrets";
import { authMethodFor, clearHost, readHost, writeHost, type AuthMethod } from "./state";

export interface AuthDeps {
  secrets: SecretStore;
  fetch: Fetch;
  readHost: () => string | null;
  writeHost: (host: string) => void;
  clearHost: () => void;
  authMethodFor?: (host: string) => AuthMethod;
  fallbackHost?: () => Promise<string | null>;
}

export function routeByAuthMethod(
  direct: Fetch,
  glab: Fetch,
  methodFor: (host: string) => AuthMethod,
): Fetch {
  return ((input: string | URL | Request, init?: RequestInit) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return methodFor(new URL(href).origin) === "glab" ? glab(input, init) : direct(input, init);
  }) as Fetch;
}

export function defaultAuthDeps(): AuthDeps {
  return {
    secrets: defaultSecretStore(),
    fetch: routeByAuthMethod(fetch, createGlabFetch(), authMethodFor),
    readHost,
    writeHost,
    clearHost,
    authMethodFor,
    fallbackHost: async () => (await listAccounts()).active,
  };
}

function methodOf(deps: AuthDeps, host: string): AuthMethod {
  return deps.authMethodFor?.(host) ?? "token";
}

const REQUIRED_SCOPE = "api";

interface TokenSelf {
  name: string;
  scopes: string[];
  expires_at: string | null;
  active: boolean;
}

interface CurrentUser {
  username: string;
  name: string;
}

export function normalizeHost(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error("Enter the GitLab address, e.g. https://gitlab.com.");
  }
  if (url.protocol !== "https:") {
    throw new Error("The GitLab address must start with https://.");
  }
  return url.origin;
}

export function accountFor(host: string): string {
  return new URL(host).host;
}

async function describe(connection: Connection, fetchImpl: Fetch): Promise<AuthStatus> {
  if (connection.glab) {
    const user = await rest<CurrentUser>(connection, "/user", fetchImpl);
    return {
      connected: true,
      host: connection.host,
      user: { username: user.username, name: user.name },
      token: null,
    };
  }
  const [user, token] = await Promise.all([
    rest<CurrentUser>(connection, "/user", fetchImpl),
    rest<TokenSelf>(connection, "/personal_access_tokens/self", fetchImpl),
  ]);
  if (!token.active) {
    throw new GitLabError("This token is no longer active.", 401);
  }
  return {
    connected: true,
    host: connection.host,
    user: { username: user.username, name: user.name },
    token: { name: token.name, scopes: token.scopes, expiresAt: token.expires_at },
  };
}

export async function storedConnection(deps: AuthDeps): Promise<Connection | null> {
  const host = deps.readHost() ?? (await deps.fallbackHost?.()) ?? null;
  if (!host) {
    return null;
  }
  if (methodOf(deps, host) === "glab") {
    return { host, token: "", glab: true };
  }
  const token = await deps.secrets.read(accountFor(host));
  return token ? { host, token } : null;
}

export async function requireConnection(deps: AuthDeps): Promise<Connection> {
  const connection = await storedConnection(deps);
  if (!connection) {
    throw new Error("Not connected to GitLab. Connect in Settings → GitLab.");
  }
  return connection;
}

export async function authStatus(deps: AuthDeps): Promise<AuthStatus> {
  const connection = await storedConnection(deps);
  if (!connection) {
    return { connected: false, host: deps.readHost(), error: null };
  }
  try {
    return await describe(connection, deps.fetch);
  } catch (error) {
    if (error instanceof GitLabError && error.status === 401) {
      return {
        connected: false,
        host: connection.host,
        error: connection.glab ? notSignedIn(connection.host) : error.message,
      };
    }
    throw error;
  }
}

function notSignedIn(host: string): string {
  return `glab is not signed in to ${accountFor(host)}. Run: glab auth login --hostname ${accountFor(host)}`;
}

export async function connect(deps: AuthDeps, input: { host: string; token: string }): Promise<AuthStatus> {
  const host = normalizeHost(input.host);
  const token = input.token.trim();
  if (!token) {
    throw new Error("Paste a personal access token.");
  }
  let status: AuthStatus;
  try {
    status = await describe({ host, token }, deps.fetch);
  } catch (error) {
    if (error instanceof GitLabError && error.status === 401) {
      throw new Error("GitLab rejected this token. Check that it is copied whole and not expired.");
    }
    throw error;
  }
  if (status.connected && status.token && !status.token.scopes.includes(REQUIRED_SCOPE)) {
    throw new Error(`The token needs the "${REQUIRED_SCOPE}" scope to post comments and resolve threads.`);
  }
  await deps.secrets.write(accountFor(host), token);
  deps.writeHost(host);
  return status;
}

export async function disconnect(deps: AuthDeps): Promise<AuthStatus> {
  const host = deps.readHost();
  if (host && methodOf(deps, host) === "token") {
    await deps.secrets.remove(accountFor(host));
  }
  deps.clearHost();
  return { connected: false, host: host ?? null, error: null };
}
