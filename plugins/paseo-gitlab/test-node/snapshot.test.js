import { test } from "node:test";
import assert from "node:assert/strict";
import { validateSnapshotDocument } from "../server/vendor/paseo-fleet-kit/src/index.js";
import { GitLabSnapshot } from "../server/router/snapshot.js";

function createFakeClient({ failing = [] } = {}) {
  const mergeRequest = {
    id: 1,
    iid: 42,
    project_id: 7,
    title: "Add payment gateway",
    web_url: "https://gitlab.example.com/core/backend/-/merge_requests/42",
    updated_at: "2026-10-01T10:00:00Z",
    references: { full: "core/backend!42" },
    author: { username: "dev.user", name: "Dev User" },
    reviewers: [{ username: "me.user" }],
    source_branch: "feature/payments",
    target_branch: "main",
  };
  return {
    host: "https://gitlab.example.com",
    async getCurrentUser() {
      return { username: "me.user" };
    },
    async getTodos() {
      if (failing.includes("todos")) throw new Error("todos unavailable");
      return [
        {
          id: 900,
          action_name: "review_requested",
          target_type: "MergeRequest",
          target: { iid: 42, title: "Add payment gateway" },
          target_url: mergeRequest.web_url,
          project: { id: 7, path_with_namespace: "core/backend" },
          author: { username: "dev.user", name: "Dev User" },
          body: "Add payment gateway",
          updated_at: "2026-10-01T09:00:00Z",
        },
      ];
    },
    async getOpenedMergeRequests({ reviewerUsername }) {
      return reviewerUsername ? [mergeRequest] : [];
    },
    async getOpenedIssues() {
      return [
        {
          iid: 5,
          project_id: 7,
          title: "Broken login",
          web_url: "https://gitlab.example.com/core/backend/-/issues/5",
          updated_at: "2026-10-01T11:00:00Z",
          references: { full: "core/backend#5" },
          labels: ["bug"],
          author: { username: "qa.user" },
        },
      ];
    },
    async getMergeRequest() {
      if (failing.includes("details")) throw new Error("details unavailable");
      return { ...mergeRequest, head_pipeline: { id: 77, status: "failed", web_url: "https://ci/77" } };
    },
    async call() {
      if (failing.includes("approvals")) throw new Error("approvals unavailable");
      return { approved_by: [], approvals_left: 1 };
    },
  };
}

test("GitLabSnapshot merges a review to-do into the merge request it points at", async () => {
  const snapshot = await new GitLabSnapshot({ client: createFakeClient() }).collect();

  assert.equal(snapshot.format, "paseo-channel/v1");
  assert.equal(snapshot.source, "gitlab");
  assert.deepEqual(validateSnapshotDocument(snapshot), { valid: true });
  assert.equal(snapshot.items.length, 2);

  const mergeRequestItem = snapshot.items.find((item) => item.meta.mr === "42");
  assert.equal(mergeRequestItem.meta.urn, "urn:gitlab:gitlab.example.com:core/backend:mr:42");
  assert.equal(mergeRequestItem.meta.kind, "mr_review_requested");
  assert.equal(mergeRequestItem.meta.pipeline, "77");
  assert.equal(mergeRequestItem.meta.todo, "900");
  assert.match(mergeRequestItem.content, /pipeline failed/);
  assert.equal("reply_action" in mergeRequestItem, false);
});

test("GitLabSnapshot keeps the other sources when one of them fails", async () => {
  const snapshot = await new GitLabSnapshot({ client: createFakeClient({ failing: ["todos"] }) }).collect();

  assert.deepEqual(snapshot.errors, [{ source: "todos", error: "todos unavailable" }]);
  assert.equal(snapshot.items.length, 2);
  const issueItem = snapshot.items.find((item) => item.meta.issue === "5");
  assert.equal(issueItem.meta.kind, "issue_assigned");
  assert.equal(issueItem.meta.author, "qa.user");
  assert.match(issueItem.content, /labels: bug/);
});

test("a merge request whose details and approvals did not load says so instead of inventing facts", async () => {
  const snapshot = await new GitLabSnapshot({
    client: createFakeClient({ failing: ["details", "approvals"] }),
  }).collect();

  const mergeRequestItem = snapshot.items.find((item) => item.meta.mr === "42");
  assert.match(mergeRequestItem.content, /details not loaded/);
  assert.match(mergeRequestItem.content, /approvals not loaded/);
  assert.doesNotMatch(mergeRequestItem.content, /no pipeline|approved by: nobody/);
  assert.deepEqual(snapshot.errors, [
    { source: "mr:7!42", error: "details unavailable" },
    { source: "mr:7!42:approvals", error: "approvals unavailable" },
  ]);
});

test("an item that cannot be built is reported in errors and the rest of the snapshot is kept", async () => {
  const client = createFakeClient();
  client.getTodos = async () => [
    {
      id: 901,
      action_name: "mentioned",
      target_type: "Issue",
      target: { iid: 5, title: "Broken login" },
      author: { username: "qa.user" },
      updated_at: "2026-10-01T09:00:00Z",
    },
  ];

  const snapshot = await new GitLabSnapshot({ client }).collect();

  assert.deepEqual(snapshot.errors, [
    { source: "todo:901", error: "todo project is required to build a channel event" },
  ]);
  assert.equal(snapshot.items.length, 2);
  assert.equal(
    snapshot.items.some((item) => item.meta.issue === "5"),
    true,
  );
});
