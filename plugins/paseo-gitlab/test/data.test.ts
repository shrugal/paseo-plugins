import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { htmlToText, safeUrl } from "../client/html/sanitize";
import { fittingCount, logText, mergeStatusLabel, shortReference, timeAgo } from "../client/ui/format";
import { createHandlers } from "../server/handlers";
import { fetchImage, uploadApiPath } from "../server/images";
import { parseJobLog } from "../server/log";
import {
  numericId,
  projectPathOf,
  toDetail,
  toLists,
  toPipeline,
  toRelatedMergeRequests,
} from "../server/queries";

const HOST = "https://gitlab.example.com";

describe("projectPathOf", () => {
  it("strips the issue or MR number from a full reference", () => {
    assert.equal(projectPathOf("group/sub/project#12"), "group/sub/project");
    assert.equal(projectPathOf("group/project!3456"), "group/project");
  });
});

describe("toLists", () => {
  const row = (reference: string, updatedAt: string) => ({
    iid: reference.split(/[#!]/)[1]!,
    title: `Title of ${reference}`,
    webUrl: `${HOST}/${reference}`,
    reference,
    updatedAt,
    userNotesCount: 0,
    headPipeline: { iid: "9", status: "FAILED" },
    labels: { nodes: [{ title: "bug", color: "#f00", textColor: "#fff" }] },
  });

  it("merges authored and assigned into one list with both roles, newest first", () => {
    const lists = toLists({
      currentUser: {
        authoredMergeRequests: {
          nodes: [row("g/p!1", "2026-09-20T00:00:00Z"), row("g/p!2", "2026-09-22T00:00:00Z")],
        },
        assignedMergeRequests: {
          nodes: [row("g/p!2", "2026-09-22T00:00:00Z"), row("g/p!3", "2026-09-21T00:00:00Z")],
        },
        reviewRequestedMergeRequests: null,
        todos: null,
      },
      assignedIssues: { nodes: [] },
      authoredIssues: { nodes: [row("g/p#7", "2026-09-01T00:00:00Z")] },
    });
    assert.deepEqual(
      lists.mergeRequests.map((item) => [item.reference, item.roles]),
      [
        ["g/p!2", ["author", "assignee"]],
        ["g/p!3", ["assignee"]],
        ["g/p!1", ["author"]],
      ],
    );
    assert.equal(lists.mergeRequests[0]?.pipelineStatus, "FAILED");
    assert.deepEqual(
      lists.issues.map((item) => [item.kind, item.projectPath, item.roles]),
      [["issue", "g/p", ["author"]]],
    );
    assert.deepEqual(lists.reviewMergeRequests, []);
  });

  it("turns to-dos on issues and MRs into openable targets and keeps the rest as links", () => {
    const lists = toLists({
      currentUser: {
        authoredMergeRequests: null,
        assignedMergeRequests: null,
        reviewRequestedMergeRequests: null,
        todos: {
          nodes: [
            {
              id: "gid://gitlab/Todo/1",
              action: "directly_addressed",
              body: "@someone please look",
              createdAt: "2026-09-23T00:00:00Z",
              targetType: "ISSUE",
              targetUrl: `${HOST}/g/p/-/issues/5#note_1`,
              author: { username: "a", name: "A" },
              target: { webUrl: `${HOST}/g/p/-/issues/5`, iid: "5", title: "Broken", reference: "g/p#5" },
            },
            {
              id: "gid://gitlab/Todo/2",
              action: "build_failed",
              body: "",
              createdAt: "2026-09-23T00:00:00Z",
              targetType: "COMMIT",
              targetUrl: `${HOST}/g/p/-/commit/abc`,
              author: null,
              target: { webUrl: `${HOST}/g/p/-/commit/abc` },
            },
          ],
        },
      },
      assignedIssues: null,
      authoredIssues: null,
    });
    assert.deepEqual(lists.todos[0]?.target, { kind: "issue", projectPath: "g/p", iid: "5" });
    assert.equal(lists.todos[0]?.title, "Broken");
    assert.equal(lists.todos[1]?.target, null);
    assert.equal(lists.todos[1]?.webUrl, `${HOST}/g/p/-/commit/abc`);
  });
});

describe("toDetail", () => {
  it("keeps threads with their notes and defaults what an issue does not have", () => {
    const detail = toDetail(
      "issue",
      {
        id: "gid://gitlab/Issue/1",
        iid: "1",
        title: "T",
        state: "opened",
        webUrl: `${HOST}/g/p/-/issues/1`,
        reference: "g/p#1",
        createdAt: "2026-09-01T00:00:00Z",
        descriptionHtml: null,
        author: null,
        discussions: {
          nodes: [
            {
              id: "gid://gitlab/Discussion/a",
              resolvable: false,
              resolved: false,
              notes: {
                nodes: [
                  {
                    id: "n1",
                    bodyHtml: "<p>hi</p>",
                    system: false,
                    createdAt: "2026-09-02T00:00:00Z",
                    author: { username: "u", name: "U" },
                  },
                ],
              },
            },
          ],
        },
      },
      "me",
    );
    assert.equal(detail.descriptionHtml, "");
    assert.deepEqual(detail.reviewers, []);
    assert.equal(detail.sourceBranch, null);
    assert.equal(detail.sourceBranchExists, false);
    assert.equal(detail.sourceProjectPath, null);
    assert.equal(detail.discussions[0]?.notes[0]?.bodyHtml, "<p>hi</p>");
    assert.deepEqual(detail.pipelines, []);
  });

  it("names the project a merge request's source branch is in and whether the branch still exists", () => {
    const mergeRequest = {
      id: "gid://gitlab/MergeRequest/1",
      iid: "7",
      title: "T",
      state: "opened",
      webUrl: `${HOST}/g/p/-/merge_requests/7`,
      reference: "g/p!7",
      createdAt: "2026-09-01T00:00:00Z",
      descriptionHtml: null,
      author: null,
      sourceBranch: "main",
      targetBranch: "main",
    };
    const fork = toDetail(
      "mr",
      { ...mergeRequest, sourceBranchExists: true, sourceProject: { fullPath: "fork/p" } },
      "me",
    );
    assert.equal(fork.projectPath, "g/p");
    assert.equal(fork.sourceProjectPath, "fork/p");
    assert.equal(fork.sourceBranchExists, true);
    const deletedFork = toDetail(
      "mr",
      { ...mergeRequest, sourceBranchExists: false, sourceProject: null },
      "me",
    );
    assert.equal(deletedFork.sourceProjectPath, null);
    assert.equal(deletedFork.sourceBranchExists, false);
  });
});

const summary = (id: number, iid: number, createdAt: string, ref = "refs/merge-requests/7/head") => ({
  id: `gid://gitlab/Ci::Pipeline/${id}`,
  iid: String(iid),
  status: "SUCCESS",
  ref,
  createdAt,
  project: null,
});

const mergedMergeRequest = {
  id: "gid://gitlab/MergeRequest/1",
  iid: "7",
  title: "T",
  state: "merged",
  webUrl: `${HOST}/g/p/-/merge_requests/7`,
  reference: "g/p!7",
  createdAt: "2026-09-01T00:00:00Z",
  descriptionHtml: null,
  author: null,
  targetBranch: "live",
  mergeCommitSha: "merge-sha",
  diffRefs: { baseSha: "b", headSha: "head-sha", startSha: "s" },
  pipelines: {
    nodes: [
      summary(806, 497, "2026-09-02T00:00:00Z"),
      { ...summary(807, 498, "2026-09-03T00:00:00Z"), project: { fullPath: "fork/p" } },
    ],
  },
};

describe("merge request pipelines", () => {
  it("numbers pipelines by their id, puts the merge pipeline first, then the newest", () => {
    const detail = toDetail(
      "mr",
      mergedMergeRequest,
      "me",
      summary(808, 499, "2026-09-04T00:00:00Z", "live"),
    );
    assert.deepEqual(
      detail.pipelines.map((pipeline) => [
        pipeline.number,
        pipeline.iid,
        pipeline.merge,
        pipeline.projectPath,
      ]),
      [
        ["808", "499", true, "g/p"],
        ["807", "498", false, "fork/p"],
        ["806", "497", false, "g/p"],
      ],
    );
  });

  it("looks the merge pipeline up on the target branch at the merge commit", async () => {
    const operations: { name: string; variables: Record<string, unknown> }[] = [];
    let state = "merged";
    const fetchImpl = (async (url: string, init?: { body?: string }) => {
      if (url.endsWith("/api/v4/user")) {
        return Response.json({ username: "me" });
      }
      const body = JSON.parse(init?.body ?? "{}") as { query: string; variables: Record<string, unknown> };
      const name = body.query.match(/query\s+(\w+)/)?.[1] ?? "?";
      operations.push({ name, variables: body.variables });
      return Response.json({
        data:
          name === "PaseoGitLabMergePipeline"
            ? { project: { pipelines: { nodes: [summary(808, 499, "2026-09-04T00:00:00Z", "live")] } } }
            : { project: { mergeRequest: { ...mergedMergeRequest, state } } },
      });
    }) as unknown as typeof fetch;
    const handlers = createHandlers({
      secrets: { read: async () => "token", write: async () => {}, remove: async () => {} },
      fetch: fetchImpl,
      readHost: () => HOST,
      writeHost() {},
      clearHost() {},
    });
    const detail = await handlers.detail({ kind: "mr", projectPath: "g/p", iid: "7" });
    assert.deepEqual(operations[1], {
      name: "PaseoGitLabMergePipeline",
      variables: { path: "g/p", ref: "live", sha: "merge-sha" },
    });
    assert.equal(detail.pipelines[0]?.number, "808");
    assert.equal(detail.pipelines[0]?.merge, true);

    operations.length = 0;
    state = "opened";
    await handlers.detail({ kind: "mr", projectPath: "g/p", iid: "7" });
    assert.deepEqual(
      operations.map((operation) => operation.name),
      ["PaseoGitLabMergeRequest"],
    );
  });
});

describe("fittingCount", () => {
  it("counts the chips that fit, with gaps between them", () => {
    assert.equal(fittingCount([100, 100, 100], 250, 10), 2);
    assert.equal(fittingCount([100, 100, 100], 320, 10), 3);
    assert.equal(fittingCount([100, undefined, 100], 1000, 10), 1);
    assert.equal(fittingCount([300], 0, 10), 0);
  });
});

describe("uploadApiPath", () => {
  it("maps GitLab's upload paths onto the uploads API", () => {
    assert.equal(
      uploadApiPath("/-/project/69/uploads/8b317cf12025f0c88e61947796bb7397/shot.png", HOST),
      "/projects/69/uploads/8b317cf12025f0c88e61947796bb7397/shot.png",
    );
    assert.equal(
      uploadApiPath(`${HOST}/group/project/uploads/8b317cf12025f0c88e61947796bb7397/a.png`, HOST),
      "/projects/group%2Fproject/uploads/8b317cf12025f0c88e61947796bb7397/a.png",
    );
  });

  it("never sends the token to another host", async () => {
    assert.equal(
      uploadApiPath("https://evil.example.com/-/project/1/uploads/0123456789abcdef/a.png", HOST),
      null,
    );
    let called = false;
    const result = await fetchImage(
      { host: HOST, token: "t" },
      "https://evil.example.com/-/project/1/uploads/0123456789abcdef/a.png",
      (async () => {
        called = true;
        return new Response("");
      }) as unknown as typeof fetch,
    );
    assert.equal(result, null);
    assert.equal(called, false);
  });

  it("turns image bytes into a data URL whatever the content type, anything else into null, and fails on an HTTP error", async () => {
    const src = "/-/project/1/uploads/0123456789abcdef/a.png";
    const reply = (body: Uint8Array | string, init?: ResponseInit) =>
      (async () => new Response(body as BodyInit, init)) as unknown as typeof fetch;
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]);
    assert.equal(
      await fetchImage(
        { host: HOST, token: "t" },
        src,
        reply(png, { headers: { "content-type": "application/octet-stream" } }),
      ),
      `data:image/png;base64,${Buffer.from(png).toString("base64")}`,
    );
    const svg = "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>";
    assert.equal(
      await fetchImage(
        { host: HOST, token: "t" },
        src,
        reply(svg, { headers: { "content-type": "image/svg+xml" } }),
      ),
      null,
    );
    await assert.rejects(
      fetchImage({ host: HOST, token: "t" }, src, reply("{}", { status: 404 })),
      /GitLab returned 404/,
    );
  });
});

describe("image proxy limits", () => {
  it("rejects upload filenames that would leave the uploads path", () => {
    for (const name of ["%2e%2e", "%2E%2E", ".", "a%2Fb", "a%5Cb", "%E0%A4%A"]) {
      assert.equal(uploadApiPath(`/-/project/1/uploads/0123456789abcdef/${name}`, HOST), null, name);
    }
    assert.equal(
      uploadApiPath("/-/project/1/uploads/0123456789abcdef/my%20shot.png", HOST),
      "/projects/1/uploads/0123456789abcdef/my%20shot.png",
    );
  });

  it("stops reading an image larger than 5 MB", async () => {
    const src = "/-/project/1/uploads/0123456789abcdef/a.png";
    const big = new Uint8Array(5 * 1024 * 1024 + 1);
    big.set([0x89, 0x50, 0x4e, 0x47]);
    const streamed = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(big);
        controller.close();
      },
    });
    for (const body of [big, streamed]) {
      const result = await fetchImage(
        { host: HOST, token: "t" },
        src,
        (async () => new Response(body as BodyInit)) as unknown as typeof fetch,
      );
      assert.equal(result, null);
    }
  });
});

describe("client helpers", () => {
  it("lets only http, https and mailto links through", () => {
    assert.equal(safeUrl("/u/someone", HOST), `${HOST}/u/someone`);
    assert.equal(safeUrl("javascript:alert(1)", HOST), null);
    assert.equal(safeUrl("data:text/html,x", HOST), null);
  });

  it("flattens HTML to text for clients without a DOM", () => {
    assert.equal(htmlToText("<p>a &amp; b</p><p>&lt;c&gt;</p>"), "a & b\n<c>");
  });

  it("formats references, ages and merge statuses", () => {
    assert.equal(shortReference("group/sub/project!12"), "project !12");
    assert.equal(timeAgo("2026-09-23T10:00:00Z", Date.parse("2026-09-23T13:30:00Z")), "3h");
    assert.equal(mergeStatusLabel("DISCUSSIONS_NOT_RESOLVED"), "Unresolved threads");
    assert.equal(mergeStatusLabel("SOMETHING_NEW"), "Something new");
  });

  it("turns a job log back into plain text without colors", () => {
    assert.equal(logText(parseJobLog("a\n\x1b[31mb\x1b[0m c\n\nd").lines), "a\nb c\n\nd");
  });
});

describe("toPipeline", () => {
  it("keeps stages in order, links trigger jobs to their downstream pipeline, and makes paths absolute", () => {
    const pipeline = toPipeline(
      "g/p",
      {
        id: "gid://gitlab/Ci::Pipeline/5",
        iid: "42",
        status: "FAILED",
        ref: "refs/merge-requests/7/head",
        sha: "0123456789abcdef",
        duration: 65,
        createdAt: "2026-09-23T00:00:00Z",
        finishedAt: null,
        path: "/g/p/-/pipelines/5",
        retryable: true,
        cancelable: false,
        user: null,
        detailedStatus: { label: "failed" },
        stages: {
          nodes: [
            {
              name: "test",
              status: "failed",
              jobs: {
                nodes: [
                  {
                    id: "gid://gitlab/Ci::Build/11",
                    name: "unit",
                    status: "FAILED",
                    duration: 12,
                    startedAt: null,
                    allowFailure: false,
                    manualJob: false,
                    retryable: true,
                    cancelable: false,
                    playable: false,
                    webPath: "/g/p/-/jobs/11",
                    artifacts: {
                      nodes: [{ name: "report", fileType: "ARCHIVE", size: "2048", downloadPath: "/a" }],
                    },
                    downstreamPipeline: null,
                  },
                  {
                    id: "gid://gitlab/Ci::Bridge/12",
                    name: "trigger",
                    status: "SUCCESS",
                    duration: null,
                    startedAt: null,
                    allowFailure: false,
                    manualJob: null,
                    retryable: false,
                    cancelable: false,
                    playable: false,
                    webPath: null,
                    downstreamPipeline: { iid: "3", status: "SUCCESS", project: { fullPath: "g/child" } },
                  },
                ],
              },
            },
          ],
        },
      },
      HOST,
    );
    assert.equal(pipeline.webUrl, `${HOST}/g/p/-/pipelines/5`);
    assert.equal(pipeline.stages[0]?.jobs[0]?.webUrl, `${HOST}/g/p/-/jobs/11`);
    assert.deepEqual(pipeline.stages[0]?.jobs[1]?.downstream, {
      projectPath: "g/child",
      iid: "3",
      status: "SUCCESS",
    });
    assert.equal(pipeline.number, "5");
    assert.equal(pipeline.stages[0]?.jobs[0]?.artifacts[0]?.size, 2048);
    assert.equal(numericId("gid://gitlab/Ci::Build/1042565"), "1042565");
  });
});

describe("parseJobLog", () => {
  const stamp = (text: string, continuation = false) =>
    `2026-09-23T14:09:44.898508Z 00O${continuation ? "+" : ""} ${text}`;

  it("drops runner timestamps, joins continuations and turns section markers into titles", () => {
    const raw = [
      stamp("\x1b[0KRunning with gitlab-runner\x1b[0;m"),
      stamp("section_start:1790172584:prepare_executor\r\x1b[0K"),
      stamp('\x1b[0K\x1b[36;1mPreparing the "shell" executor\x1b[0;m', true),
      stamp("\x1b[32;1mJob succeeded\x1b[0;m"),
      stamp("section_end:1790172585:prepare_executor\r\x1b[0K"),
      "",
    ].join("\n");
    const log = parseJobLog(raw);
    assert.deepEqual(log.lines, [
      { section: false, segments: [{ text: "Running with gitlab-runner", color: null, bold: false }] },
      { section: true, segments: [{ text: 'Preparing the "shell" executor', color: "cyan", bold: true }] },
      { section: false, segments: [{ text: "Job succeeded", color: "green", bold: true }] },
    ]);
  });

  it("keeps only the last drawing of a progress bar, reads plain logs, and keeps the tail when capped", () => {
    assert.deepEqual(parseJobLog("10%\r50%\r100% done\r\n").lines, [
      { section: false, segments: [{ text: "100% done", color: null, bold: false }] },
    ]);
    const capped = parseJobLog(["a", "b", "c", "d"].join("\n"), 2);
    assert.equal(capped.totalLines, 4);
    assert.deepEqual(
      capped.lines.map((line) => line.segments[0]?.text),
      ["c", "d"],
    );
  });
});

describe("list filters", () => {
  const person = (username: string) => ({ username, name: `Name ${username}`, avatarUrl: null });
  const item = (author: string, assignees: string[], reviewers: string[] = []) =>
    ({
      author: person(author),
      assignees: assignees.map(person),
      reviewers: reviewers.map(person),
    }) as unknown as import("../shared/contract").ListItem;

  it("resolves me to the viewer and drops or maps the filters an issue does not have", async () => {
    const { DEFAULT_LIST_FILTERS, itemFilters, ME } = await import("../client/ui/filters");
    assert.deepEqual(itemFilters("mr", { ...DEFAULT_LIST_FILTERS, reviewer: "sam", state: "merged" }, "jo"), {
      kind: "mr",
      author: null,
      assignee: "jo",
      reviewer: "sam",
      state: "merged",
    });
    assert.deepEqual(
      itemFilters("issue", { author: ME, assignee: null, reviewer: "sam", state: "all" }, "jo"),
      {
        kind: "issue",
        author: "jo",
        assignee: null,
        reviewer: null,
        state: "all",
      },
    );
    assert.equal(itemFilters("issue", { ...DEFAULT_LIST_FILTERS, state: "merged" }, "jo").state, "closed");
  });

  it("lists everyone on the items, the most frequent first", async () => {
    const { peopleIn } = await import("../client/ui/filters");
    assert.deepEqual(
      peopleIn([item("mira", ["jo"], ["sam"]), item("jo", ["jo"]), item("sam", ["nadia"])]).map(
        (entry) => entry.username,
      ),
      ["jo", "sam", "mira", "nadia"],
    );
  });

  it("keeps the known people that match, then the found ones, each once", async () => {
    const { matchingPeople } = await import("../client/ui/filters");
    const known = [person("jo"), person("mira"), person("sam")];
    assert.deepEqual(
      matchingPeople(known, "").map((entry) => entry.username),
      ["jo", "mira", "sam"],
    );
    assert.deepEqual(
      matchingPeople(known, "@MI", [person("sam"), person("mike")]).map((entry) => entry.username),
      ["mira", "sam", "mike"],
    );
  });

  it("leaves out of a row the people and labels the list is filtered by", async () => {
    const { rowDetails } = await import("../client/ui/filters");
    const label = (title: string) => ({ title, color: "#000", textColor: "#fff" });
    const row = { ...item("mira", ["jo", "sam"], ["nadia"]), labels: [label("bug"), label("ui")] };
    const usernames = (people: { username: string }[] | null) =>
      people?.map((entry) => entry.username) ?? null;
    const shown = rowDetails(row, null);
    assert.deepEqual(
      [usernames(shown.assignees), usernames(shown.reviewers), usernames(shown.authors)],
      [["jo", "sam"], ["nadia"], ["mira"]],
    );
    assert.deepEqual(
      shown.labels.map((entry) => entry.title),
      ["bug", "ui"],
    );
    const filtered = rowDetails(row, { author: "mira", assignee: "jo", reviewer: "nadia", labels: ["bug"] });
    assert.deepEqual(
      [usernames(filtered.assignees), usernames(filtered.reviewers), usernames(filtered.authors)],
      [["sam"], null, null],
    );
    assert.deepEqual(
      filtered.labels.map((entry) => entry.title),
      ["ui"],
    );
  });
});

describe("label filters", () => {
  const label = (title: string) => ({ title, color: "#000", textColor: "#fff" });
  const item = (reference: string, labels: string[]) =>
    ({ reference, labels: labels.map(label) }) as unknown as import("../shared/contract").ListItem;
  const items = [item("a", ["bug", "backend"]), item("b", ["bug"]), item("c", ["frontend"])];

  it("lists the labels on a list, most used first", async () => {
    const { labelsIn } = await import("../client/ui/filters");
    assert.deepEqual(
      labelsIn(items).map((entry) => [entry.label.title, entry.count]),
      [
        ["bug", 2],
        ["backend", 1],
        ["frontend", 1],
      ],
    );
  });

  it("keeps the items that carry every selected label", async () => {
    const { byLabels } = await import("../client/ui/filters");
    assert.deepEqual(
      byLabels(items, ["bug"]).map((entry) => entry.reference),
      ["a", "b"],
    );
    assert.deepEqual(
      byLabels(items, ["bug", "backend"]).map((entry) => entry.reference),
      ["a"],
    );
    assert.equal(byLabels(items, []).length, 3);
  });
});

describe("an issue's related merge requests", () => {
  const mergeRequest = (iid: number, extra: Record<string, unknown> = {}) => ({
    iid,
    title: `MR ${iid}`,
    state: "opened",
    references: { full: `g/p!${iid}` },
    ...extra,
  });

  it("lists the closing ones first and each one once, with GitLab's pipeline status", () => {
    const closing = mergeRequest(5, {
      draft: true,
      head_pipeline: { status: "running" },
      assignees: [{ username: "ana", name: "Ana", avatar_url: `${HOST}/ana.png` }],
    });
    const related = toRelatedMergeRequests(
      [mergeRequest(3, { state: "merged" }), closing, mergeRequest(7, { references: { full: "o/q!7" } })],
      [closing],
    );
    assert.deepEqual(related[0], {
      kind: "mr",
      projectPath: "g/p",
      iid: "5",
      reference: "g/p!5",
      title: "MR 5",
      state: "opened",
      draft: true,
      pipelineStatus: "RUNNING",
      closesIssue: true,
      assignees: [{ username: "ana", name: "Ana", avatarUrl: `${HOST}/ana.png` }],
    });
    assert.deepEqual(
      related.map((item) => [
        item.reference,
        item.projectPath,
        item.state,
        item.closesIssue,
        item.pipelineStatus,
      ]),
      [
        ["g/p!5", "g/p", "opened", true, "RUNNING"],
        ["g/p!3", "g/p", "merged", false, null],
        ["o/q!7", "o/q", "opened", false, null],
      ],
    );
  });

  it("asks GitLab for the related and the closing merge requests of the issue", async () => {
    const urls: string[] = [];
    const handlers = createHandlers({
      secrets: { read: async () => "token", write: async () => {}, remove: async () => {} },
      fetch: (async (url: string) => {
        urls.push(url);
        return Response.json(url.includes("/closed_by") ? [] : [mergeRequest(9)]);
      }) as unknown as typeof fetch,
      readHost: () => HOST,
      writeHost() {},
      clearHost() {},
    });
    const related = await handlers.issueMergeRequests({ projectPath: "g/sub/p", iid: "12" });
    assert.deepEqual(
      related.map((item) => [item.reference, item.closesIssue]),
      [["g/p!9", false]],
    );
    assert.deepEqual(urls.sort(), [
      `${HOST}/api/v4/projects/g%2Fsub%2Fp/issues/12/closed_by?per_page=100`,
      `${HOST}/api/v4/projects/g%2Fsub%2Fp/issues/12/related_merge_requests?per_page=100`,
    ]);
  });
});
