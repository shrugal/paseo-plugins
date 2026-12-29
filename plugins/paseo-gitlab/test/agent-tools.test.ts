import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AgentToolContext } from "@getpaseo/plugin/server";
import { apiPath, createAgentTools, type AgentToolAccess } from "../server/agent-tools";
import type { AuthDeps } from "../server/auth";
import { DEMO_HOST, withDemo } from "../server/demo";
import { createHandlers } from "../server/handlers";
import { readHost } from "../server/state";

const CWD = "/work/webapp";
const READ = ["gitlab_get_item", "gitlab_search_items", "gitlab_list_todos", "gitlab_get_pipeline"];

function setup(access: AgentToolAccess, remote = "git@demo.gitlab.local:acme/webapp.git") {
  const requests: { method: string; url: string; host: string | null }[] = [];
  const demo = withDemo({
    secrets: { read: async () => null, write: async () => {}, remove: async () => {} },
    fetch: async () => assert.fail("the network must not be used"),
    readHost,
    writeHost: () => {},
    clearHost: () => {},
  });
  const auth: AuthDeps = {
    ...demo,
    fetch: ((input: string, init?: RequestInit) => {
      requests.push({ method: init?.method ?? "GET", url: String(input), host: readHost() });
      return demo.fetch(input, init);
    }) as typeof fetch,
  };
  const toolsFor = createAgentTools({
    auth,
    handlers: createHandlers(auth),
    hosts: async () => ["https://other.example.com", DEMO_HOST],
    access: async () => access,
    git: async (_directory, args) => (args[0] === "remote" ? remote : "feature"),
  });
  const run = async (name: string, input: unknown) => {
    const tool = (await toolsFor(CWD)).find((candidate) => candidate.name === name);
    assert.ok(tool, `${name} is not attached`);
    const result = await tool.execute(tool.input.parse(input), { agent: { cwd: CWD } } as AgentToolContext);
    return result.text ?? "";
  };
  return { toolsFor, run, requests, access };
}

describe("agent tools", () => {
  it("are attached only in a checkout of a connected GitLab, with writes only when allowed", async () => {
    const names = async (access: AgentToolAccess, remote?: string) =>
      (await setup(access, remote).toolsFor(CWD)).map((tool) => tool.name);
    const readOnly = [...READ, "gitlab_get_job_log", "gitlab_api"];
    assert.deepEqual(await names({ read: true, write: false }), readOnly);
    assert.deepEqual(await names({ read: true, write: true }), [
      ...readOnly,
      "gitlab_add_comment",
      "gitlab_mark_todo_done",
    ]);
    assert.deepEqual(await names({ read: false, write: true }), []);
    assert.deepEqual(await names({ read: true, write: true }, "git@github.com:acme/webapp.git"), []);
  });

  it("read as the GitLab the checkout belongs to, in its project", async () => {
    const { run, requests } = setup({ read: true, write: false });
    const item = await run("gitlab_get_item", { reference: "!128" });
    assert.match(item, /^Merge request .*!128/);
    assert.match(item, /Thread \S+, unresolved/);
    assert.match(await run("gitlab_search_items", { kind: "issue" }), /#\d+ /);
    assert.match(await run("gitlab_list_todos", {}), /gid:\/\/|by @/);
    assert.match(await run("gitlab_get_pipeline", {}), /Pipeline #.*\n[\s\S]*job \d+/);
    assert.ok((await run("gitlab_get_job_log", { job_id: "1", lines: 2 })).split("\n").length <= 2);
    assert.match(
      await run("gitlab_api", { endpoint: "projects/acme%2Fwebapp/repository/branches" }),
      /"name"/,
    );
    assert.ok(requests.length > 0);
    for (const request of requests) {
      assert.equal(new URL(request.url).origin, DEMO_HOST);
      assert.equal(request.host, DEMO_HOST);
    }
  });

  it("cannot write through the read-only API tool, and stop when turned off mid-session", async () => {
    const { run, requests, toolsFor, access } = setup({ read: true, write: false });
    await run("gitlab_api", { endpoint: "user", method: "DELETE", body: { a: 1 } });
    assert.deepEqual(
      requests.map((request) => request.method),
      ["GET"],
    );
    access.write = true;
    const comment = (await toolsFor(CWD)).find((tool) => tool.name === "gitlab_add_comment")!;
    access.write = false;
    await assert.rejects(
      async () =>
        comment.execute({ reference: "!128", body: "x" }, { agent: { cwd: CWD } } as AgentToolContext),
      /turned off/,
    );
  });

  it("write once allowed", async () => {
    const { run, requests } = setup({ read: true, write: true });
    assert.match(
      await run("gitlab_add_comment", { reference: "!128", body: "Done" }),
      /^Commented on .*!128/,
    );
    await run("gitlab_api", { endpoint: "projects/1/issues", method: "POST", body: { title: "x" } });
    assert.equal(requests.at(-1)?.method, "POST");
  });
});

describe("apiPath", () => {
  it("stays under /api/v4 of the host", () => {
    assert.equal(apiPath(DEMO_HOST, "/projects/a%2Fb", { per_page: 5 }), "/projects/a%2Fb?per_page=5");
    assert.equal(apiPath(DEMO_HOST, "api/v4/user"), "/user");
    for (const endpoint of [
      "https://attacker.example/x",
      "../graphql",
      "%2e%2e/graphql",
      "\\\\attacker.example/x",
      "http://demo.gitlab.local/api/v4/user",
    ]) {
      assert.throws(() => apiPath(DEMO_HOST, endpoint), /relative to \/api\/v4/, endpoint);
    }
  });
});
