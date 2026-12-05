import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// config.js resolves ~/.config at import time, so point HOME at a scratch folder first.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-gitlab-router-"));
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(home, "state");
for (const name of ["GITLAB_HOST", "GITLAB_TOKEN", "GITLAB_PROJECT_ID", "GITLAB_AUTH"])
  delete process.env[name];

const { loadConfig, saveConfig, redactConfig, normalizeHost, getConfigPath } =
  await import("../server/router/config.js");
const { GitLabClient } = await import("../server/router/gitlab-client.js");

const HOST = "https://gitlab.example.com";

function clientWith(fetchImpl) {
  const client = new GitLabClient({ host: HOST, token: "secret-token" });
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return fetchImpl(String(url), init);
  };
  return { client, calls, restore: () => (globalThis.fetch = original) };
}

const json = (body, init = {}) =>
  new Response(JSON.stringify(body), {
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });

describe("GitLabClient keeps the token on the configured host", () => {
  test("relative endpoints go to /api/v4 on the host", async () => {
    const { client, calls, restore } = clientWith(() => json({ ok: true }));
    try {
      await client.request("projects/1/issues", { params: { state: "opened" } });
      assert.equal(calls[0].url, `${HOST}/api/v4/projects/1/issues?state=opened`);
      assert.equal(calls[0].init.headers["PRIVATE-TOKEN"], "secret-token");
    } finally {
      restore();
    }
  });

  test("absolute URLs on another origin are rejected before any request", async () => {
    const { client, calls, restore } = clientWith(() => json({}));
    try {
      for (const endpoint of [
        "https://attacker.example/x",
        "http://gitlab.example.com/api/v4/user",
        "//attacker.example/x",
        "https://gitlab.example.com.attacker.example/api/v4/user",
      ]) {
        await assert.rejects(client.request(endpoint), /Refusing to send the GitLab token/, endpoint);
      }
      assert.equal(calls.length, 0);
    } finally {
      restore();
    }
  });

  test("absolute URLs on the same origin are allowed", async () => {
    const { client, calls, restore } = clientWith(() => json({}));
    try {
      await client.request(`${HOST}/api/v4/user`);
      assert.equal(calls[0].url, `${HOST}/api/v4/user`);
    } finally {
      restore();
    }
  });

  test("a redirect to another origin is not followed", async () => {
    const { client, calls, restore } = clientWith(
      () => new Response(null, { status: 302, headers: { location: "https://attacker.example/steal" } }),
    );
    try {
      await assert.rejects(
        client.request("user"),
        /Refusing to send the GitLab token to https:\/\/attacker.example/,
      );
      assert.equal(calls.length, 1);
    } finally {
      restore();
    }
  });

  test("a same-origin redirect is followed", async () => {
    const { client, calls, restore } = clientWith((url) =>
      url.endsWith("/old")
        ? new Response(null, { status: 301, headers: { location: "/api/v4/new" } })
        : json({ moved: true }),
    );
    try {
      assert.deepEqual(await client.request("old"), { moved: true });
      assert.deepEqual(
        calls.map((call) => call.url),
        [`${HOST}/api/v4/old`, `${HOST}/api/v4/new`],
      );
    } finally {
      restore();
    }
  });

  test("unknown HTTP methods are rejected", async () => {
    const { client, calls, restore } = clientWith(() => json({}));
    try {
      await assert.rejects(client.request("user", { method: "TRACE" }), /Unsupported HTTP method/);
      assert.equal(calls.length, 0);
    } finally {
      restore();
    }
  });
});

describe("router config", () => {
  beforeEach(() => {
    fs.rmSync(path.dirname(getConfigPath()), { recursive: true, force: true });
    fs.rmSync(process.env.XDG_STATE_HOME, { recursive: true, force: true });
    for (const name of ["GITLAB_HOST", "GITLAB_TOKEN", "GITLAB_PROJECT_ID", "GITLAB_AUTH"])
      delete process.env[name];
  });
  afterEach(() => {
    for (const name of ["GITLAB_HOST", "GITLAB_TOKEN", "GITLAB_PROJECT_ID", "GITLAB_AUTH"])
      delete process.env[name];
  });

  test("only https hosts are accepted", () => {
    assert.equal(normalizeHost("gitlab.example.com/"), HOST);
    assert.equal(normalizeHost(`${HOST}/some/path`), HOST);
    assert.throws(() => normalizeHost("http://gitlab.example.com"), /must use https/);
  });

  test("environment variables override the config file, and the host stays normalized", () => {
    saveConfig({ host: "file.example.com", token: "file-token", defaultProjectId: 7 });
    assert.equal(loadConfig().host, "https://file.example.com");
    process.env.GITLAB_HOST = HOST;
    process.env.GITLAB_TOKEN = "env-token";
    process.env.GITLAB_PROJECT_ID = "9";
    const config = loadConfig();
    assert.equal(config.host, HOST);
    assert.equal(config.token, "env-token");
    assert.equal(config.defaultProjectId, 9);
  });

  test("an http host is reported and blocks every request", async () => {
    process.env.GITLAB_HOST = "http://gitlab.example.com";
    process.env.GITLAB_TOKEN = "env-token";
    const config = loadConfig();
    assert.equal(config.token, null);
    assert.match(config.configError, /must use https/);
    await assert.rejects(new GitLabClient(config).request("user"), /must use https/);
  });

  test("the token and account saved by the plugin UI are used when nothing else is set", () => {
    const state = path.join(process.env.XDG_STATE_HOME, "paseo-gitlab");
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(path.join(state, "config.json"), JSON.stringify({ hosts: [HOST], active: HOST }));
    fs.writeFileSync(path.join(state, "token-gitlab.example.com"), "ui-token\n");
    const config = loadConfig();
    assert.equal(config.host, HOST);
    assert.equal(config.token, process.platform === "darwin" ? config.token : "ui-token");
  });

  test("the config file is private and printed output never contains the token", () => {
    saveConfig({ token: "file-token" });
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(getConfigPath()).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.dirname(getConfigPath())).mode & 0o777, 0o700);
    }
    assert.equal(redactConfig(loadConfig()).token, "<redacted>");
    assert.equal(redactConfig({ token: null }).token, null);
  });
});

describe("router with glab", () => {
  const state = () => path.join(process.env.XDG_STATE_HOME, "paseo-gitlab");
  const writeState = (accounts) => {
    fs.mkdirSync(state(), { recursive: true });
    fs.writeFileSync(path.join(state(), "config.json"), JSON.stringify(accounts));
  };
  beforeEach(() => {
    fs.rmSync(path.dirname(getConfigPath()), { recursive: true, force: true });
    fs.rmSync(process.env.XDG_STATE_HOME, { recursive: true, force: true });
  });
  afterEach(() => {
    for (const name of ["GITLAB_HOST", "GITLAB_TOKEN", "GITLAB_AUTH"]) delete process.env[name];
  });

  test("with glab logins on, a host without a saved token uses glab", () => {
    writeState({ hosts: ["https://saved.example.com"], active: "https://saved.example.com", useGlab: true });
    process.env.GITLAB_HOST = HOST;
    const config = loadConfig();
    assert.equal(config.host, HOST);
    assert.equal(config.auth, "glab");
    assert.equal(config.token, null);
  });

  test("a host with a saved token keeps it, and glab logins off means tokens only", () => {
    writeState({ hosts: [HOST], active: HOST, useGlab: true });
    assert.equal(loadConfig().auth, "token");
    writeState({ hosts: [], active: null, useGlab: false });
    process.env.GITLAB_HOST = HOST;
    assert.equal(loadConfig().auth, "token");
  });

  test("without a saved account the router watches glab's default host", () => {
    writeState({ hosts: [], active: null, useGlab: true });
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-gitlab-glab-"));
    fs.writeFileSync(
      path.join(bin, "glab"),
      `#!${process.execPath}\nprocess.stdout.write("gitlab.example.com\\n");\n`,
      {
        mode: 0o755,
      },
    );
    const savedPath = process.env.PATH;
    process.env.PATH = bin;
    try {
      const config = loadConfig();
      assert.equal(config.host, HOST);
      assert.equal(config.auth, "glab");
    } finally {
      process.env.PATH = savedPath;
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  test("an explicit token wins over glab logins, and GITLAB_AUTH=glab wins over a token", () => {
    writeState({ hosts: [], active: null, useGlab: true });
    process.env.GITLAB_HOST = HOST;
    process.env.GITLAB_TOKEN = "env-token";
    assert.deepEqual([loadConfig().auth, loadConfig().token], ["token", "env-token"]);
    process.env.GITLAB_AUTH = "glab";
    assert.deepEqual([loadConfig().auth, loadConfig().token], ["glab", null]);
  });

  test("an unknown auth method is reported and cannot be saved", () => {
    process.env.GITLAB_AUTH = "password";
    assert.match(loadConfig().configError, /auth must be "token" or "glab"/);
    delete process.env.GITLAB_AUTH;
    assert.throws(() => saveConfig({ auth: "password" }), /auth must be/);
  });

  test("requests go through glab without the token header or the global fetch", async () => {
    const calls = [];
    const glabFetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return json({ username: "someone" });
    };
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new Error("global fetch must not be used");
    };
    try {
      const client = new GitLabClient({ host: HOST, auth: "glab", token: null }, { glabFetch });
      assert.deepEqual(await client.getCurrentUser(), { username: "someone" });
      assert.equal(calls[0].url, `${HOST}/api/v4/user`);
      assert.equal(calls[0].init.headers["PRIVATE-TOKEN"], undefined);
      await assert.rejects(client.request("https://attacker.example/x"), /Refusing/);
      assert.equal(calls.length, 1);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("GitLabClient list scopes", () => {
  test("instance-wide lists ask for the signed-in user's items instead of scope=all", async () => {
    const { client, calls, restore } = clientWith(() => json([]));
    try {
      await client.getOpenedIssues({ projectId: null, assigneeUsername: "me" });
      await client.getOpenedIssues({ projectId: null, authorUsername: "me" });
      await client.getOpenedMergeRequests({ projectId: null, reviewerUsername: "me" });
      await client.getOpenedMergeRequests({ projectId: null, authorUsername: "me" });
      const scopes = calls.map((call) => new URL(call.url).searchParams.get("scope"));
      assert.deepEqual(scopes, ["assigned_to_me", "created_by_me", "reviews_for_me", "created_by_me"]);
      assert.equal(new URL(calls[0].url).pathname, "/api/v4/issues");
    } finally {
      restore();
    }
  });

  test("project lists keep scope=all", async () => {
    const { client, calls, restore } = clientWith(() => json([]));
    try {
      await client.getOpenedIssues({ projectId: 12, assigneeUsername: "someone" });
      const url = new URL(calls[0].url);
      assert.equal(url.pathname, "/api/v4/projects/12/issues");
      assert.equal(url.searchParams.get("scope"), "all");
      assert.equal(url.searchParams.get("assignee_username"), "someone");
    } finally {
      restore();
    }
  });
});
