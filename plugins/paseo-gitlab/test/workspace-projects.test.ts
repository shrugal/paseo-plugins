import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createHandlers } from "../server/handlers";
import { parentGroup, toGroupProjects, toWorkspaceMergeRequest, type RawWorkspace } from "../server/queries";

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
