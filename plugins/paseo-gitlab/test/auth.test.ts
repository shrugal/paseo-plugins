import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  accountFor,
  authStatus,
  connect,
  disconnect,
  normalizeHost,
  routeByAuthMethod,
  type AuthDeps,
} from "../server/auth";
import type { AuthMethod } from "../server/state";
import { keychainStore, type SecretStore } from "../server/secrets";

const HOST = "https://gitlab.example.com";

function memoryStore(): SecretStore & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    async read(account) {
      return entries.get(account) ?? null;
    },
    async write(account, secret) {
      entries.set(account, secret);
    },
    async remove(account) {
      entries.delete(account);
    },
  };
}

function fakeGitLab(options: { status?: number; scopes?: string[]; active?: boolean } = {}) {
  const calls: { url: string; auth: string | null }[] = [];
  const fetchImpl = (async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, auth: init?.headers?.Authorization ?? null });
    if (options.status && options.status !== 200) {
      return new Response("{}", { status: options.status });
    }
    if (url.endsWith("/api/v4/user")) {
      return Response.json({ username: "someone", name: "Some One" });
    }
    if (url.endsWith("/api/v4/personal_access_tokens/self")) {
      return Response.json({
        name: "Paseo",
        scopes: options.scopes ?? ["api"],
        expires_at: "2027-01-01",
        active: options.active ?? true,
      });
    }
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

function deps(fetchImpl: typeof fetch, secrets = memoryStore(), glabFetch?: typeof fetch) {
  let host: string | null = null;
  const methods = new Map<string, AuthMethod>();
  const value: AuthDeps = {
    secrets,
    fetch: fetchImpl,
    readHost: () => host,
    writeHost: (next, method = "token") => {
      host = next;
      methods.set(next, method);
    },
    clearHost: () => {
      if (host) methods.delete(host);
      host = null;
    },
    authMethodFor: (next) => methods.get(next) ?? "token",
    glabFetch,
  };
  return { value, secrets, methods, host: () => host };
}

function unused(): typeof fetch {
  return (async () => {
    throw new Error("the direct fetch must not be used for a glab host");
  }) as unknown as typeof fetch;
}

describe("normalizeHost", () => {
  it("keeps only the https origin", () => {
    assert.equal(normalizeHost(" https://gitlab.example.com/group/project "), HOST);
  });

  it("refuses plain http and garbage", () => {
    assert.throws(() => normalizeHost("http://gitlab.example.com"), /https/);
    assert.throws(() => normalizeHost("gitlab"), /address/);
  });
});

describe("connect", () => {
  it("checks the token with GitLab, then stores it under the host", async () => {
    const gitlab = fakeGitLab();
    const setup = deps(gitlab.fetchImpl);
    const status = await connect(setup.value, { host: `${HOST}/`, token: " glpat-abc123 " });

    assert.equal(status.connected, true);
    assert.equal(setup.host(), HOST);
    assert.equal(setup.secrets.entries.get("gitlab.example.com"), "glpat-abc123");
    assert.ok(gitlab.calls.every((call) => call.auth === "Bearer glpat-abc123"));
  });

  it("stores nothing when GitLab rejects the token", async () => {
    const setup = deps(fakeGitLab({ status: 401 }).fetchImpl);
    await assert.rejects(connect(setup.value, { host: HOST, token: "glpat-bad" }), /rejected/);
    assert.equal(setup.secrets.entries.size, 0);
    assert.equal(setup.host(), null);
  });

  it("stores nothing for a token without the api scope", async () => {
    const setup = deps(fakeGitLab({ scopes: ["read_api"] }).fetchImpl);
    await assert.rejects(connect(setup.value, { host: HOST, token: "glpat-read" }), /"api" scope/);
    assert.equal(setup.secrets.entries.size, 0);
  });

  it("keeps each host's token when a second GitLab is added", async () => {
    const setup = deps(fakeGitLab().fetchImpl);
    await connect(setup.value, { host: HOST, token: "glpat-one" });
    await connect(setup.value, { host: "https://other.example.com", token: "glpat-two" });
    assert.deepEqual([...setup.secrets.entries.keys()], ["gitlab.example.com", "other.example.com"]);
  });
});

describe("authStatus and disconnect", () => {
  it("reports a stored token GitLab no longer accepts as disconnected, with the reason", async () => {
    const secrets = memoryStore();
    secrets.entries.set("gitlab.example.com", "glpat-expired");
    const setup = deps(fakeGitLab({ status: 401 }).fetchImpl, secrets);
    setup.value.writeHost(HOST);

    const status = await authStatus(setup.value);
    assert.equal(status.connected, false);
    assert.equal(status.connected === false && status.host, HOST);
    assert.match(status.connected === false ? (status.error ?? "") : "", /rejected/);
  });

  it("forgets the token and the host", async () => {
    const setup = deps(fakeGitLab().fetchImpl);
    await connect(setup.value, { host: HOST, token: "glpat-abc" });
    await disconnect(setup.value);
    assert.equal(setup.secrets.entries.size, 0);
    assert.deepEqual(await authStatus(setup.value), { connected: false, host: null, error: null });
  });
});

describe("glab sign-in", () => {
  it("checks glab's login with GitLab and saves the host without a token", async () => {
    const glab = fakeGitLab();
    const secrets = memoryStore();
    secrets.entries.set("gitlab.example.com", "glpat-old");
    const setup = deps(unused(), secrets, glab.fetchImpl);
    const status = await connect(setup.value, { host: HOST, method: "glab" });

    assert.deepEqual(status, {
      connected: true,
      host: HOST,
      user: { username: "someone", name: "Some One" },
      token: null,
    });
    assert.equal(setup.host(), HOST);
    assert.equal(setup.methods.get(HOST), "glab");
    assert.equal(setup.secrets.entries.size, 0);
    assert.deepEqual(
      glab.calls.map((call) => call.url),
      [`${HOST}/api/v4/user`],
    );
  });

  it("explains how to sign glab in when it is not signed in to the host", async () => {
    const setup = deps(unused(), memoryStore(), fakeGitLab({ status: 401 }).fetchImpl);
    await assert.rejects(
      connect(setup.value, { host: HOST, method: "glab" }),
      /glab auth login --hostname gitlab\.example\.com/,
    );
    assert.equal(setup.host(), null);
  });

  it("reports a glab host whose login stopped working, and leaves stored tokens alone on disconnect", async () => {
    const glab = fakeGitLab();
    const secrets = memoryStore();
    const setup = deps(fakeGitLab({ status: 401 }).fetchImpl, secrets, glab.fetchImpl);
    await connect(setup.value, { host: HOST, method: "glab" });
    secrets.entries.set("other.example.com", "glpat-other");

    const status = await authStatus(setup.value);
    assert.equal(status.connected, false);
    assert.match(status.connected === false ? (status.error ?? "") : "", /glab auth login/);

    await disconnect(setup.value);
    assert.equal(setup.methods.size, 0);
    assert.deepEqual([...secrets.entries.keys()], ["other.example.com"]);
  });

  it("switching a glab host back to a token stores the token", async () => {
    const setup = deps(fakeGitLab().fetchImpl, memoryStore(), fakeGitLab().fetchImpl);
    await connect(setup.value, { host: HOST, method: "glab" });
    await connect(setup.value, { host: HOST, token: "glpat-new" });
    assert.equal(setup.methods.get(HOST), "token");
    assert.equal(setup.secrets.entries.get("gitlab.example.com"), "glpat-new");
  });

  it("routes requests for glab hosts through glab and the rest through fetch", async () => {
    const seen: string[] = [];
    const tag = (name: string) =>
      (async (input: string) => {
        seen.push(`${name} ${input}`);
        return new Response("{}");
      }) as unknown as typeof fetch;
    const route = routeByAuthMethod(tag("direct"), tag("glab"), (host) => (host === HOST ? "glab" : "token"));
    await route(`${HOST}/api/v4/user`);
    await route("https://other.example.com/api/v4/user");
    assert.deepEqual(seen, [`glab ${HOST}/api/v4/user`, "direct https://other.example.com/api/v4/user"]);
  });
});

describe("keychainStore", () => {
  it("writes the token through stdin, never through argv", async () => {
    const runs: { args: string[]; stdin?: string }[] = [];
    const store = keychainStore(async (args, stdin) => {
      runs.push({ args, stdin });
      return { code: 0, stdout: "" };
    });
    await store.write(accountFor(HOST), "glpat-secret_value-1");

    assert.equal(runs.length, 1);
    assert.deepEqual(runs[0]!.args, ["-i"]);
    assert.ok(!runs[0]!.args.join(" ").includes("glpat-secret_value-1"));
    assert.equal(
      runs[0]!.stdin,
      "add-generic-password -U -a gitlab.example.com -s paseo-gitlab -w glpat-secret_value-1\n",
    );
  });

  it("refuses a value that would need quoting", async () => {
    const store = keychainStore(async () => ({ code: 0, stdout: "" }));
    await assert.rejects(store.write("gitlab.example.com", "glpat bad; rm"), /cannot be stored/);
  });
});
