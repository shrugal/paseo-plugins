import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { createGlabFetch, listGlabHosts, parseGlabAuthStatus, parseGlabResponse, runGlab } =
  await import("../server/glab.js");

const HOST = "https://gitlab.example.com";

function http(status, body, headers = { "Content-Type": "application/json" }) {
  const head = [`HTTP/2.0 ${status}`, ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`)].join("\r\n");
  return Buffer.concat([Buffer.from(`${head}\r\n\r\n`), Buffer.isBuffer(body) ? body : Buffer.from(body)]);
}

function recorder(output, extra = {}) {
  const calls = [];
  const run = async (args, options = {}) => {
    calls.push({ args, input: options.input, files: extra.onRun?.(args) });
    return { code: 0, stdout: output, stderr: "", ...extra.result };
  };
  return { calls, glabFetch: createGlabFetch({ run }) };
}

describe("glab fetch", () => {
  test("sends a REST GET through glab api for the URL's host, without the plugin's credentials", async () => {
    const { calls, glabFetch } = recorder(http("200 OK", '{"ok":true}'));
    const response = await glabFetch(`${HOST}/api/v4/projects/a%2Fb/merge_requests?state=opened`, {
      headers: { Authorization: "Bearer glpat-x", "PRIVATE-TOKEN": "glpat-x", Accept: "application/json" },
    });
    assert.deepEqual(await response.json(), { ok: true });
    assert.deepEqual(calls[0].args, [
      "api",
      "--hostname",
      "gitlab.example.com",
      "--include",
      "--method",
      "GET",
      "--header",
      "accept: application/json",
      "--",
      "projects/a%2Fb/merge_requests?state=opened",
    ]);
    assert.ok(!calls[0].args.join(" ").includes("glpat"));
  });

  test("posts GraphQL with the body on stdin", async () => {
    const { calls, glabFetch } = recorder(http("200 OK", '{"data":{}}'));
    const body = JSON.stringify({ query: "{ currentUser { username } }", variables: {} });
    await glabFetch(`${HOST}/api/graphql`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    assert.deepEqual(calls[0].args.slice(-4), ["--input", "-", "--", "graphql"]);
    assert.equal(calls[0].input, body);
    assert.ok(calls[0].args.includes("content-type: application/json"));
  });

  test("passes GitLab's error status and body through, and keeps binary bodies intact", async () => {
    const missing = recorder(http("404 Not Found", '{"message":"404 Not Found"}'), { result: { code: 1 } });
    const notFound = await missing.glabFetch(`${HOST}/api/v4/projects/0`);
    assert.equal(notFound.status, 404);
    assert.equal(notFound.ok, false);

    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);
    const image = recorder(http("200 OK", png, { "Content-Type": "image/png" }));
    const response = await image.glabFetch(`${HOST}/api/v4/projects/1/uploads/abc/a.png`);
    assert.equal(response.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);

    const empty = recorder(http("204 No Content", ""));
    assert.equal((await empty.glabFetch(`${HOST}/api/v4/todos/1`, { method: "DELETE" })).status, 204);
  });

  test("only sends https API URLs through glab", async () => {
    const { calls, glabFetch } = recorder(http("200 OK", "{}"));
    await assert.rejects(glabFetch(`${HOST}/-/profile`), /Only GitLab API URLs/);
    await assert.rejects(glabFetch("http://gitlab.example.com/api/v4/user"), /https/);
    assert.equal(calls.length, 0);
  });

  test("uploads files from a private temp folder under their own name, and removes it", async () => {
    let seen = null;
    const { calls, glabFetch } = recorder(http("201 Created", '{"markdown":"![a](/uploads/a.png)"}'), {
      onRun: (args) => {
        const file = args[args.indexOf("--form") + 1].replace(/^file=@/, "");
        seen = { file, content: fs.readFileSync(file, "utf8") };
      },
    });
    const form = new FormData();
    form.append("file", new Blob(["image bytes"], { type: "image/png" }), "../../evil name.png");
    const response = await glabFetch(`${HOST}/api/v4/projects/1/uploads`, { method: "POST", body: form });
    assert.equal(response.status, 201);
    assert.equal(path.basename(seen.file), "evil name.png");
    assert.equal(seen.content, "image bytes");
    assert.ok(!calls[0].args.some((arg) => /content-type/i.test(arg)));
    assert.equal(fs.existsSync(seen.file), false);
  });

  test("refuses form values that glab would read as a local file", async () => {
    const { calls, glabFetch } = recorder(http("200 OK", "{}"));
    const form = new FormData();
    form.append("branch", "@/etc/passwd");
    await assert.rejects(
      glabFetch(`${HOST}/api/v4/projects/1/uploads`, { method: "POST", body: form }),
      /cannot start with "@"/,
    );
    assert.equal(calls.length, 0);
  });

  test("turns a glab failure without a response into a network error with glab's message", async () => {
    const { glabFetch } = recorder(Buffer.alloc(0), {
      result: {
        code: 1,
        stderr: "\x1b[31m  ERROR  \x1b[0m\n  dial tcp: lookup gitlab.example.com: no such host.\n",
      },
    });
    await assert.rejects(glabFetch(`${HOST}/api/v4/user`), (error) => {
      assert.ok(error instanceof TypeError);
      assert.match(error.message, /glab could not reach gitlab\.example\.com: dial tcp: lookup/);
      return true;
    });
  });

  test("parses header blocks with LF line ends too", () => {
    const parsed = parseGlabResponse(Buffer.from("HTTP/1.1 200 OK\nX-Next-Page: 2\n\n[]"));
    assert.equal(parsed.status, 200);
    assert.equal(parsed.headers.get("x-next-page"), "2");
    assert.equal(parsed.body.toString(), "[]");
    assert.equal(parseGlabResponse(Buffer.from("not http")), null);
  });
});

describe("glab logins", () => {
  const STATUS = [
    "gitlab.com",
    "  \u2713 Logged in to gitlab.com as someone (keyring)",
    "  \u2713 API calls for gitlab.com are made over https protocol.",
    "gitlab.example.com",
    "  \x1b[32m\u2713\x1b[0m Logged in to gitlab.example.com as someone (config.yml)",
    "  \u2713 API calls for gitlab.example.com are made over https protocol.",
    "insecure.example.com",
    "  \u2713 Logged in to insecure.example.com as someone (config.yml)",
    "  \u2713 API calls for insecure.example.com are made over http protocol.",
    "broken.example.com",
    "  x broken.example.com: API call failed: 401 Unauthorized",
  ].join("\n");

  test("lists the https hosts glab is signed in to", () => {
    assert.deepEqual(parseGlabAuthStatus(STATUS), ["https://gitlab.com", "https://gitlab.example.com"]);
  });

  test("reads glab's status from both streams and reports when nothing is signed in", async () => {
    const run = async () => ({ code: 1, stdout: Buffer.alloc(0), stderr: STATUS });
    assert.deepEqual(await listGlabHosts({ run }), {
      hosts: ["https://gitlab.com", "https://gitlab.example.com"],
      error: null,
    });
    const silent = async () => ({ code: 1, stdout: Buffer.alloc(0), stderr: "" });
    assert.deepEqual(await listGlabHosts({ run: silent }), {
      hosts: [],
      error: "glab is not signed in to any GitLab.",
    });
    const unreadable = async () => ({
      code: 1,
      stdout: Buffer.alloc(0),
      stderr: "failed to read configuration: open /home/u/.config/glab-cli/config.yml: permission denied\n",
    });
    assert.deepEqual(await listGlabHosts({ run: unreadable }), {
      hosts: [],
      error:
        "glab found no usable login: failed to read configuration: open /home/u/.config/glab-cli/config.yml: permission denied",
    });
    const missing = async () => {
      throw new Error("glab is not installed or not on the PATH of the Paseo daemon.");
    };
    assert.match((await listGlabHosts({ run: missing })).error, /not installed/);
  });
});

const REPORT = (args) =>
  `process.stdout.write(JSON.stringify({ token: process.env.GITLAB_TOKEN ?? null, host: process.env.GITLAB_HOST ?? null, args: ${args}, input: require("fs").readFileSync(0, "utf8") }));\n`;

function installFakeGlab(bin) {
  if (process.platform !== "win32") {
    const script = `#!${process.execPath}\n${REPORT("process.argv.slice(2)")}`;
    fs.writeFileSync(path.join(bin, "glab"), script, { mode: 0o755 });
    return {};
  }
  const preload = path.join(bin, "glab.cjs");
  const args = `[require("path").basename(process.argv[1]), ...process.argv.slice(2)]`;
  fs.writeFileSync(preload, `${REPORT(args)}process.exit(0);\n`);
  fs.copyFileSync(process.execPath, path.join(bin, "glab.exe"));
  return { NODE_OPTIONS: `--require "${preload.replaceAll("\\", "/")}"` };
}

async function withEnv(overrides, run) {
  const saved = Object.fromEntries(Object.keys(overrides).map((name) => [name, process.env[name]]));
  Object.assign(process.env, overrides);
  try {
    await run();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

describe("runGlab", () => {
  test("hides token and host variables from glab so its per-host login applies", async () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-gitlab-glab-"));
    const overrides = {
      PATH: bin,
      GITLAB_TOKEN: "glpat-other-host",
      GITLAB_HOST: "other.example.com",
      ...installFakeGlab(bin),
    };
    try {
      await withEnv(overrides, async () => {
        const result = await runGlab(["api", "user"], { input: "body" });
        assert.deepEqual(JSON.parse(result.stdout.toString()), {
          token: null,
          host: null,
          args: ["api", "user"],
          input: "body",
        });
      });
    } finally {
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  test(
    "finds glab in its Windows install folder when it is not on the PATH",
    { skip: process.platform !== "win32" },
    async () => {
      const localAppData = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-gitlab-localappdata-"));
      const bin = path.join(localAppData, "Programs", "glab");
      const empty = path.join(localAppData, "empty");
      fs.mkdirSync(bin, { recursive: true });
      fs.mkdirSync(empty);
      try {
        await withEnv({ PATH: empty, LOCALAPPDATA: localAppData, ...installFakeGlab(bin) }, async () => {
          const result = await runGlab(["api", "user"], { input: "body" });
          const { args, input } = JSON.parse(result.stdout.toString());
          assert.deepEqual({ args, input }, { args: ["api", "user"], input: "body" });
        });
      } finally {
        fs.rmSync(localAppData, { recursive: true, force: true });
      }
    },
  );

  test("says so when glab is not installed", async () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-gitlab-nobin-"));
    try {
      await withEnv({ PATH: empty, LOCALAPPDATA: empty }, () =>
        assert.rejects(runGlab(["api", "user"]), /glab is not installed/),
      );
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });
});
