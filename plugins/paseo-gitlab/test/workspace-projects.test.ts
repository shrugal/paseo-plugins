import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { relativeReference } from "../client/ui/format";
import { createHandlers } from "../server/handlers";
import { switchBranch } from "../server/workspace";
import {
  issueReferences,
  refersToIssue,
  parentGroup,
  toGroupProjects,
  toWorkspaceMergeRequest,
  type RawWorkspace,
} from "../server/queries";

const HOST = "https://gitlab.example.com";

const row = (iid: string, extra: Record<string, unknown> = {}) => ({
  iid,
  title: `MR ${iid}`,
  webUrl: `${HOST}/g/p/-/merge_requests/${iid}`,
  reference: `g/p!${iid}`,
  updatedAt: "2026-12-01T10:00:00Z",
  ...extra,
});

function workspace(open: object[], merged: object[]): RawWorkspace {
  return {
    project: {
      repository: { rootRef: "main" },
      mergeRequests: { nodes: open },
      merged: { nodes: merged },
    },
  } as unknown as RawWorkspace;
}

describe("the branch's merge request", () => {
  it("prefers the open merge request and counts its unresolved threads", () => {
    const raw = workspace(
      [
        row("7", {
          discussions: {
            nodes: [
              { resolvable: true, resolved: false },
              { resolvable: true, resolved: true },
            ],
          },
        }),
      ],
      [row("3", { mergedAt: "2026-11-30T09:00:00Z" })],
    );
    const state = toWorkspaceMergeRequest(raw, "feature");
    assert.equal(state.mergeRequest?.iid, "7");
    assert.equal(state.mergedAt, null);
    assert.equal(state.unresolvedThreads, 1);
  });

  it("falls back to the most recently merged one when none is open", () => {
    const state = toWorkspaceMergeRequest(
      workspace([], [row("3", { mergedAt: "2026-11-30T09:00:00Z" })]),
      "feature",
    );
    assert.equal(state.mergeRequest?.iid, "3");
    assert.equal(state.mergedAt, "2026-11-30T09:00:00Z");
    assert.equal(state.unresolvedThreads, 0);
  });

  it("shows no merged merge request on the default branch", () => {
    const state = toWorkspaceMergeRequest(
      workspace([], [row("3", { mergedAt: "2026-11-30T09:00:00Z" })]),
      "main",
    );
    assert.deepEqual(state, { mergeRequest: null, mergedAt: null, unresolvedThreads: 0 });
  });
});

describe("projects in the same group", () => {
  it("takes the group from the project path", () => {
    assert.equal(parentGroup("acme/web/app"), "acme/web");
    assert.equal(parentGroup("acme/app"), "acme");
    assert.equal(parentGroup("app"), null);
  });

  it("leaves out archived projects and those without issues, sorted by name", () => {
    const projects = toGroupProjects({
      namespace: {
        projects: {
          nodes: [
            { fullPath: "acme/web", name: "web", archived: false, issuesEnabled: true },
            { fullPath: "acme/old", name: "old", archived: true, issuesEnabled: true },
            { fullPath: "acme/mirror", name: "mirror", archived: false, issuesEnabled: false },
            { fullPath: "acme/api", name: "api", archived: false, issuesEnabled: null },
          ],
        },
      },
    });
    assert.deepEqual(
      projects.map((project) => project.fullPath),
      ["acme/api", "acme/web"],
    );
    assert.deepEqual(toGroupProjects({ namespace: null }), []);
  });

  it("asks GitLab for the parent group's projects, and nothing for a project outside a group", async () => {
    const calls: Record<string, unknown>[] = [];
    const handlers = createHandlers({
      secrets: { read: async () => "token", write: async () => {}, remove: async () => {} },
      fetch: (async (_url: string, init?: { body?: string }) => {
        calls.push((JSON.parse(init?.body ?? "{}") as { variables: Record<string, unknown> }).variables);
        return Response.json({
          data: {
            namespace: { projects: { nodes: [{ fullPath: "acme/api", name: "api", archived: false }] } },
          },
        });
      }) as unknown as typeof fetch,
      readHost: () => HOST,
      writeHost() {},
      clearHost() {},
    });
    assert.deepEqual(await handlers.groupProjects({ projectPath: "acme/web", search: " ap " }), {
      group: "acme",
      projects: [{ fullPath: "acme/api", name: "api" }],
    });
    assert.deepEqual(calls, [{ group: "acme", search: "ap" }]);
    assert.deepEqual(await handlers.groupProjects({ projectPath: "solo" }), { group: "", projects: [] });
    assert.equal(calls.length, 1);
  });
});

describe("issue references", () => {
  const ref = (projectPath: string, iid: string) => ({ projectPath, iid });

  it("reads full references with a prefix or a suffix, longest project path first", () => {
    assert.deepEqual(issueReferences("g/p#12", "x/y"), [[ref("g/p", "12"), ref("x/p", "12")]]);
    assert.deepEqual(issueReferences("g/p#12-hotfix", "x/y"), [[ref("g/p", "12"), ref("x/p", "12")]]);
    assert.deepEqual(issueReferences("feat/g/sub/p#12", "x/y"), [
      [ref("feat/g/sub/p", "12"), ref("g/sub/p", "12"), ref("sub/p", "12"), ref("x/p", "12")],
    ]);
  });

  it("reads #id in the same project and project#id in the same group, once per issue", () => {
    assert.deepEqual(issueReferences("feat/#7", "x/sub/y"), [[ref("x/sub/y", "7")]]);
    assert.deepEqual(issueReferences("p#7", "x/sub/y"), [[ref("x/sub/p", "7")]]);
    assert.deepEqual(issueReferences("feat/p#7", "x/y"), [[ref("feat/p", "7"), ref("x/p", "7")]]);
    assert.deepEqual(issueReferences("x/p#7", "x/y"), [[ref("x/p", "7")]]);
    assert.deepEqual(issueReferences("Fix the test (#80), see g/p#3, y#80, x/y#80 and #80", "x/y"), [
      [ref("x/y", "80")],
      [ref("g/p", "3"), ref("x/p", "3")],
    ]);
  });

  it("ignores what only looks like a reference", () => {
    for (const text of ["main", "release/1.2", "a/b#x", "#x12"]) {
      assert.deepEqual(issueReferences(text, "x/y"), [], text);
    }
  });

  const issue = (projectPath: string, iid: string) => ({
    fullPath: projectPath,
    issue: {
      iid,
      title: `Issue ${iid}`,
      state: "opened",
      webUrl: `${HOST}/${projectPath}/-/issues/${iid}`,
      reference: `${projectPath}#${iid}`,
    },
  });
  const link = (projectPath: string, iid: string) => ({
    kind: "issue",
    projectPath,
    iid,
    reference: `${projectPath}#${iid}`,
    title: `Issue ${iid}`,
    state: "opened",
    webUrl: `${HOST}/${projectPath}/-/issues/${iid}`,
  });

  function fakeGitLab(answer: (name: string) => unknown) {
    const calls: { name: string; variables: Record<string, unknown> }[] = [];
    const handlers = createHandlers({
      secrets: { read: async () => "token", write: async () => {}, remove: async () => {} },
      fetch: (async (_url: string, init?: { body?: string }) => {
        const body = JSON.parse(init?.body ?? "{}") as { query: string; variables: Record<string, unknown> };
        const name = body.query.match(/query\s+(\w+)/)?.[1] ?? "?";
        calls.push({ name, variables: body.variables });
        return Response.json({ data: answer(name) });
      }) as unknown as typeof fetch,
      readHost: () => HOST,
      writeHost() {},
      clearHost() {},
    });
    return { handlers, calls };
  }

  it("looks every candidate up in one request and keeps the first that has the issue", async () => {
    const { handlers, calls } = fakeGitLab(() => ({
      issue0: null,
      issue1: issue("g/p", "12"),
      issue2: issue("x/p", "12"),
      issue3: { fullPath: "x/y", issue: null },
      issue4: issue("x/y", "4"),
    }));
    assert.deepEqual(await handlers.issueLinks({ projectPath: "x/y", text: "feat/g/p#12: #5 and #4" }), [
      link("g/p", "12"),
      link("x/y", "4"),
    ]);
    assert.deepEqual(calls, [
      {
        name: "PaseoGitLabIssueLinks",
        variables: {
          path0: "feat/g/p",
          iid0: "12",
          path1: "g/p",
          iid1: "12",
          path2: "x/p",
          iid2: "12",
          path3: "x/y",
          iid3: "5",
          path4: "x/y",
          iid4: "4",
        },
      },
    ]);
    assert.deepEqual(await handlers.issueLinks({ projectPath: "x/y", text: "Refactor the parser" }), []);
    assert.equal(calls.length, 1);
  });

  it("shows the issue the workspace's branch refers to", async () => {
    const directory = mkdtempSync(join(tmpdir(), "paseo-gitlab-branch-"));
    try {
      const git = (...args: string[]) => execFileSync("git", ["-C", directory, ...args], { stdio: "ignore" });
      git("init", "-q");
      git("checkout", "-q", "-b", "feat/g/p#12-hotfix");
      git("remote", "add", "origin", `${HOST}/g/p.git`);
      git(
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "--no-verify",
        "--allow-empty",
        "-m",
        "init",
      );
      const { handlers } = fakeGitLab((name) =>
        name === "PaseoGitLabIssueLinks"
          ? { issue0: null, issue1: issue("g/p", "12") }
          : {
              project: {
                repository: { rootRef: "main" },
                mergeRequests: { nodes: [] },
                merged: { nodes: [] },
              },
            },
      );
      const state = await handlers.workspace({ directory });
      assert.deepEqual(state.checkout, { branch: "feat/g/p#12-hotfix", projectPath: "g/p" });
      assert.deepEqual(state.issue, link("g/p", "12"));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("an issue's branches", () => {
  const issue = { projectPath: "g/sub/web", iid: "12" };

  it("names the issue relative to the repository, as GitLab does", () => {
    assert.equal(relativeReference(issue, "g/sub/web"), "#12");
    assert.equal(relativeReference(issue, "G/Sub/Web"), "#12");
    assert.equal(relativeReference(issue, "g/sub/api"), "web#12");
    assert.equal(relativeReference(issue, "g/api"), "g/sub/web#12");
    assert.equal(relativeReference(issue, "other/api"), "g/sub/web#12");
  });

  it("finds the issue again in a branch named after that reference", () => {
    for (const repository of ["g/sub/web", "g/sub/api", "g/api"]) {
      const reference = relativeReference(issue, repository);
      for (const name of [reference, `${reference}-login`, `feat/${reference}`]) {
        assert.ok(refersToIssue(name, repository, issue), `${name} in ${repository}`);
      }
    }
    assert.ok(!refersToIssue("#120", "g/sub/web", issue));
    assert.ok(!refersToIssue("#12", "g/sub/api", issue));
    assert.ok(!refersToIssue("other/web#12", "g/api", issue));
  });

  it("searches the repository's branches for the issue number and keeps those that name the issue", async () => {
    const requests: { url: string; variables: unknown }[] = [];
    const handlers = createHandlers({
      secrets: { read: async () => "token", write: async () => {}, remove: async () => {} },
      fetch: (async (url: string, init: { body: string }) => {
        requests.push({ url, variables: JSON.parse(init.body).variables });
        return Response.json({
          data: {
            project: {
              repository: {
                branchNames: [
                  "#12",
                  "#120-other",
                  "feat/#12-login",
                  "api#12",
                  "web#12-x",
                  "fix/web#12",
                  "g/sub/web#12",
                  "g/other#12",
                ],
              },
            },
          },
        });
      }) as unknown as typeof fetch,
      readHost: () => HOST,
      writeHost() {},
      clearHost() {},
    });
    assert.deepEqual(
      await handlers.issueBranches({ projectPath: "g/sub/api", issueProjectPath: "g/sub/web", iid: "12" }),
      ["web#12-x", "fix/web#12", "g/sub/web#12"],
    );
    assert.deepEqual(
      await handlers.issueBranches({ projectPath: "g/sub/web", issueProjectPath: "g/sub/web", iid: "12" }),
      ["#12", "feat/#12-login", "web#12-x", "fix/web#12", "g/sub/web#12"],
    );
    assert.deepEqual(requests[0], {
      url: `${HOST}/api/graphql`,
      variables: { path: "g/sub/api", search: "*#12*" },
    });
  });
});

describe("checking out an issue's branch", () => {
  it("fetches the branch from origin, tracks it the first time and switches to it again later", async () => {
    const root = mkdtempSync(join(tmpdir(), "paseo-gitlab-switch-"));
    const run = (directory: string, ...args: string[]) =>
      execFileSync("git", ["-C", directory, ...args], { encoding: "utf8" }).trim();
    const commit = (directory: string, message: string) =>
      run(
        directory,
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "--no-verify",
        "--allow-empty",
        "-m",
        message,
      );
    try {
      const origin = join(root, "origin.git");
      const seed = join(root, "seed");
      const work = join(root, "work");
      execFileSync("git", ["init", "-q", "--bare", origin]);
      execFileSync("git", ["init", "-q", "-b", "main", seed]);
      commit(seed, "init");
      run(seed, "remote", "add", "origin", origin);
      run(seed, "push", "-q", "--no-verify", "origin", "main");
      execFileSync("git", ["clone", "-q", origin, work]);
      run(seed, "switch", "-q", "-c", "#12-login");
      commit(seed, "login");
      run(seed, "push", "-q", "--no-verify", "origin", "#12-login");

      await switchBranch(work, "#12-login");
      assert.equal(run(work, "rev-parse", "--abbrev-ref", "HEAD"), "#12-login");
      assert.equal(run(work, "rev-parse", "--abbrev-ref", "@{upstream}"), "origin/#12-login");

      run(work, "switch", "-q", "main");
      await switchBranch(work, "#12-login");
      assert.equal(run(work, "rev-parse", "--abbrev-ref", "HEAD"), "#12-login");

      await assert.rejects(switchBranch(work, "--orphan"), /is not a branch name/);
      await assert.rejects(switchBranch(work, "#99-missing"), /#99-missing/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
