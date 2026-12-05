import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GitLabDaemon } from "../server/router/daemon.js";
import { GitLabEventDispatcher } from "../server/router/dispatcher.js";
import { SubscriptionRegistry } from "../server/router/subscriptions.js";

function tempRegistry() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-router-test-")), "subscriptions.json");
  const registry = new SubscriptionRegistry(file);
  registry.setCoordinator("COORD");
  return registry;
}

function commentOnMyMr(id) {
  return {
    id,
    project_id: 1,
    action_name: "commented on",
    author_username: "reviewer",
    target_type: "Note",
    note: { noteable_type: "MergeRequest", noteable_iid: 7, body: `comment ${id}` },
  };
}

function tempStateFile(state) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-router-test-")), "daemon-state.json");
  if (state) fs.writeFileSync(file, JSON.stringify(state));
  return file;
}

function makeDaemon({ client, sendToPaseo, initRetryMs, scope, stateFile = tempStateFile() }) {
  const registry = tempRegistry();
  const dispatcher = new GitLabEventDispatcher({
    registry,
    config: { host: "https://gitlab.example", defaultProjectId: 1 },
    scope,
  });
  const sent = [];
  dispatcher.sendToPaseo = async (agentId, text) => {
    sent.push(text);
    return sendToPaseo ? sendToPaseo() : { success: true };
  };
  const daemon = new GitLabDaemon({
    client,
    dispatcher,
    registry,
    config: {},
    initRetryMs,
    scope,
    stateFile,
    workHoursOnly: false,
  });
  daemon.currentUser = { username: "me" };
  daemon.relevantMrs = new Set(["1:7"]);
  daemon.baselinedProjects.add("1");
  daemon.needsInit = false;
  return { daemon, sent };
}

test("events beyond the first page are fetched and delivered oldest first", async () => {
  const newest = Array.from({ length: 100 }, (_, index) => commentOnMyMr(300 - index));
  const older = [commentOnMyMr(200), commentOnMyMr(199), commentOnMyMr(150)];
  const pages = [];
  const client = {
    async getProjectEvents({ page }) {
      pages.push(page);
      return page === 1 ? newest : older;
    },
  };
  const { daemon, sent } = makeDaemon({ client });
  daemon.seenEventIds.add(150);

  const result = await daemon.checkEvents();
  await daemon.deliverQueuedEvents();

  assert.equal(result.success, true);
  assert.deepEqual(pages, [1, 2]);
  assert.equal(sent.length, 1, "one poll sends one message");
  assert.equal(sent[0].split("<channel ").length - 1, 102);
  assert.match(sent[0], /^<channel source="gitlab" kind="commented_on" /);
  assert.ok(sent[0].indexOf("comment 199") < sent[0].indexOf("comment 300"), "oldest first");
  assert.ok(!sent[0].includes("comment 150"), "an event seen before is not sent again");
});

test("an event whose delivery failed is retried on the next poll, and given up after three attempts", async () => {
  const client = {
    async getProjectEvents() {
      return [commentOnMyMr(10)];
    },
  };
  const { daemon, sent } = makeDaemon({
    client,
    sendToPaseo: () => ({ success: false, error: "paseo send: connection refused" }),
  });

  for (let poll = 0; poll < 4; poll++) {
    await daemon.checkEvents();
    await daemon.deliverQueuedEvents();
  }

  assert.equal(sent.length, 3);
  assert.equal(daemon.seenEventIds.has(10), true);
});

test("a failed initialization is retried instead of stopping the daemon", async () => {
  let attempts = 0;
  const client = {
    host: "https://gitlab.example",
    defaultProjectId: 1,
    async getCurrentUser() {
      attempts++;
      if (attempts === 1) throw new Error("getaddrinfo ENOTFOUND");
      return { username: "me", name: "Me" };
    },
    async getOpenedMergeRequests() {
      return [];
    },
    async getOpenedIssues() {
      return [];
    },
    async getTodos() {
      return [];
    },
    async getProjectEvents() {
      return [];
    },
    async getPipelines() {
      return [];
    },
  };
  const { daemon } = makeDaemon({ client, initRetryMs: 5 });
  daemon.running = true;

  const initialized = await daemon.initWithRetry();

  assert.equal(initialized, true);
  assert.equal(attempts, 2);
});

test("an event of a foreign MR is not sent, even with a project-wide subscription", async () => {
  const client = {
    async getProjectEvents() {
      return [
        {
          id: 20,
          project_id: 1,
          action_name: "commented on",
          author_username: "someone",
          target_type: "Note",
          note: { noteable_type: "MergeRequest", noteable_iid: 999, body: "not ours" },
        },
      ];
    },
  };
  const { daemon, sent } = makeDaemon({ client });
  daemon.registry.add({ agentId: "COORD", projectId: 69, eventType: "all" });

  await daemon.checkEvents();
  await daemon.deliverQueuedEvents();

  assert.equal(sent.length, 0);
});

test("a merge request pipeline that fails is sent, also when it starts and fails between two polls", async () => {
  let pipelines = [
    { id: 1, ref: "refs/merge-requests/7/head", status: "running", web_url: "https://gitlab.example/p/1" },
  ];
  const client = {
    async getPipelines({ scope }) {
      assert.equal(scope, undefined, "merge request pipelines are not limited to branches");
      return pipelines;
    },
  };
  const { daemon, sent } = makeDaemon({ client });

  await daemon.checkPipelines();
  await daemon.deliverQueuedEvents();
  assert.equal(sent.length, 0, "the first look only learns the current statuses");

  pipelines = [
    { id: 2, ref: "refs/merge-requests/7/head", status: "failed", web_url: "https://gitlab.example/p/2" },
    { id: 1, ref: "refs/merge-requests/7/head", status: "failed", web_url: "https://gitlab.example/p/1" },
  ];
  await daemon.checkPipelines();
  await daemon.deliverQueuedEvents();

  assert.equal(sent.length, 1);
  assert.match(sent[0], /Pipeline #2 for !7: failed/);
  assert.match(sent[0], /Pipeline #1 for !7: running -> failed/);
});

test("everyone else's events skip mine and mine skip theirs", async () => {
  const foreign = {
    id: 30,
    project_id: 1,
    action_name: "commented on",
    author_username: "someone",
    target_type: "Note",
    note: { noteable_type: "MergeRequest", noteable_iid: 999, body: "x".repeat(500) },
  };
  const client = {
    async getProjectEvents() {
      return [foreign, commentOnMyMr(31)];
    },
  };
  const others = makeDaemon({ client, scope: "others" });

  await others.daemon.checkEvents();
  await others.daemon.deliverQueuedEvents();

  assert.equal(others.sent.length, 1);
  assert.equal(others.sent[0].split("<channel ").length - 1, 1);
  assert.match(others.sent[0], /scope="others"/);
  assert.match(others.sent[0], /!999 commented on by @someone/);
  assert.ok(!others.sent[0].includes("comment 31"), "my own MR stays out of everyone else's events");
  assert.ok(others.sent[0].includes("x".repeat(300) + "…"), "long bodies of other people's events are cut");
});

test("after a restart the events that happened while the router was down are still sent", async () => {
  const lastPollAt = new Date(Date.now() - 60_000).toISOString();
  const before = { ...commentOnMyMr(40), created_at: new Date(Date.now() - 120_000).toISOString() };
  const during = { ...commentOnMyMr(41), created_at: new Date(Date.now() - 30_000).toISOString() };
  const client = {
    host: "https://gitlab.example",
    defaultProjectId: 1,
    async getCurrentUser() {
      return { username: "me", name: "Me" };
    },
    async getOpenedMergeRequests() {
      return [{ iid: 7, project_id: 1 }];
    },
    async getOpenedIssues() {
      return [];
    },
    async getTodos() {
      return [];
    },
    async getProjectEvents() {
      return [during, before];
    },
    async getPipelines() {
      return [];
    },
  };
  const { daemon, sent } = makeDaemon({ client, stateFile: tempStateFile({ lastPollAt }) });

  await daemon.init();
  await daemon.checkEvents();
  await daemon.deliverQueuedEvents();

  assert.equal(sent.length, 1);
  assert.match(sent[0], /comment 41/);
  assert.ok(!sent[0].includes("comment 40"));
});

test("a batch that cannot be dispatched is undone and queued again, and the error goes up", async () => {
  const { daemon } = makeDaemon({ client: {} });
  const undone = [];
  daemon.queueEvent("event:1", commentOnMyMr(1), () => undone.push("event:1"));
  daemon.dispatcher.dispatchBatch = async () => {
    throw new Error("registry unreadable");
  };

  await assert.rejects(daemon.deliverQueuedEvents(), /registry unreadable/);
  assert.deepEqual(undone, ["event:1"]);
  assert.equal(daemon.pendingEvents.length, 1);
  assert.equal(daemon.pendingEvents[0].key, "event:1");
});

function routerClient({ mergeRequests = [], eventsByProject = {}, calls = [] } = {}) {
  return {
    host: "https://gitlab.example",
    defaultProjectId: null,
    async getCurrentUser() {
      calls.push("user");
      return { username: "me", name: "Me" };
    },
    async getOpenedMergeRequests({ authorUsername }) {
      calls.push("mrs");
      return authorUsername ? mergeRequests : [];
    },
    async getOpenedIssues() {
      return [];
    },
    async getTodos() {
      calls.push("todos");
      return [];
    },
    async getProjectEvents({ projectId, page = 1 }) {
      calls.push(`events:${projectId}:${page}`);
      return page === 1 ? (eventsByProject[projectId] ?? []) : [];
    },
    async getPipelines() {
      calls.push("pipelines");
      return [];
    },
  };
}

test("without a project ID the feed reads the projects of my open merge requests, matched by project", async () => {
  const comment = (id, projectId, iid) => ({
    id,
    project_id: projectId,
    action_name: "commented on",
    author_username: "reviewer",
    target_type: "Note",
    note: { noteable_type: "MergeRequest", noteable_iid: iid, body: `note ${id};` },
  });
  const eventsByProject = { 10: [comment(1, 10, 7)], 20: [comment(2, 20, 3)] };
  const client = routerClient({
    mergeRequests: [
      { iid: 7, project_id: 10 },
      { iid: 3, project_id: 20 },
    ],
    eventsByProject,
  });
  const { daemon, sent } = makeDaemon({ client });
  daemon.baselinedProjects.clear();
  daemon.relevantMrs = new Set();

  await daemon.init();
  assert.deepEqual(daemon.watchedProjects(), ["10", "20"]);

  eventsByProject[10] = [comment(12, 10, 7), comment(11, 10, 3), ...eventsByProject[10]];
  eventsByProject[20] = [comment(13, 20, 3), ...eventsByProject[20]];
  await daemon.checkEvents();
  await daemon.deliverQueuedEvents();

  assert.equal(sent.length, 1);
  assert.match(sent[0], /note 12;/);
  assert.match(sent[0], /note 13;/);
  assert.ok(!sent[0].includes("note 11;"), "!3 of project 10 is not my !3 of project 20");
  assert.ok(!sent[0].includes("note 1;") && !sent[0].includes("note 2;"), "the baseline is not sent");
  assert.ok(sent[0].indexOf("note 12;") < sent[0].indexOf("note 13;"), "oldest first across projects");
});

test("a project watched later starts from now, without its backlog", async () => {
  const client = routerClient({
    eventsByProject: {
      30: [commentOnMyMr(5), commentOnMyMr(4)].map((ev) => ({ ...ev, project_id: 30 })),
    },
  });
  const { daemon, sent } = makeDaemon({ client });
  daemon.relevantMrs = new Set(["30:7"]);

  await daemon.checkEvents();
  await daemon.deliverQueuedEvents();

  assert.equal(sent.length, 0);
  assert.ok(daemon.baselinedProjects.has("30"));
});

test("with nothing to send events to the router makes no GitLab calls, and resumes without a backlog", async () => {
  const calls = [];
  const eventsByProject = { 1: [commentOnMyMr(50)] };
  const client = routerClient({ mergeRequests: [{ iid: 7, project_id: 1 }], eventsByProject, calls });
  const { daemon, sent } = makeDaemon({ client });
  daemon.registry.setCoordinator(null);
  daemon.needsInit = true;

  assert.equal(await daemon.prepare(), true);
  await daemon.pollOnce();
  assert.deepEqual(calls, []);
  assert.equal(daemon.paused, true);
  assert.equal(daemon.getStatus().paused, true);

  daemon.registry.add({ agentId: "WORKER", mrIid: 7 });
  await daemon.pollOnce();
  assert.equal(daemon.paused, false);
  assert.ok(
    calls.includes("user") && calls.includes("events:1:1"),
    "the first poll after resuming baselines",
  );
  assert.equal(sent.length, 0, "what happened while paused is not sent");

  eventsByProject[1] = [commentOnMyMr(51), ...eventsByProject[1]];
  await daemon.pollOnce();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /comment 51/);
  assert.ok(!sent[0].includes("comment 50"));

  daemon.registry.remove({ agentId: "WORKER" });
  calls.length = 0;
  await daemon.pollOnce();
  assert.deepEqual(calls, []);
  assert.equal(daemon.paused, true);
});
