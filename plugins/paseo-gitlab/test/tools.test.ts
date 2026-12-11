import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, it } from "node:test";
import { trailingToken } from "../client/ui/tokens";
import { formatSize } from "../client/ui/format";
import { createHandlers } from "../server/handlers";
import { itemListRequest, referenceVariables, searchVariables } from "../server/queries";

const HOST = "https://gitlab.example.com";

describe("trailingToken", () => {
  it("finds the mention or reference being typed at the end", () => {
    assert.deepEqual(trailingToken("thanks @dev"), { trigger: "@", term: "dev", start: 7 });
    assert.deepEqual(trailingToken("see #"), { trigger: "#", term: "", start: 4 });
    assert.deepEqual(trailingToken("!46"), { trigger: "!", term: "46", start: 0 });
    assert.equal(trailingToken("mail me@example.com"), null);
    assert.equal(trailingToken("done @someone "), null);
  });
});

describe("search variables", () => {
  const base = { projectPath: "g/p", search: "", label: "", author: "", assignee: "" };

  it("drops empty filters, strips @, splits labels and maps merged issues to closed", () => {
    assert.deepEqual(
      searchVariables({
        ...base,
        kind: "issue",
        state: "merged",
        label: "bug, ui",
        author: "@me",
        assignee: "you",
      }),
      {
        path: "g/p",
        search: null,
        state: "closed",
        label: ["bug", "ui"],
        author: "me",
        assignee: ["you"],
      },
    );
    assert.deepEqual(
      searchVariables({ ...base, kind: "mr", state: "all", search: " gaps ", assignee: "you" }),
      {
        path: "g/p",
        search: "gaps",
        state: null,
        label: null,
        author: null,
        assignee: "you",
      },
    );
  });

  it("looks a number up by iid and anything else by title", () => {
    assert.deepEqual(referenceVariables("g/p", "46577"), { path: "g/p", search: null, iids: ["46577"] });
    assert.deepEqual(referenceVariables("g/p", "gap"), { path: "g/p", search: "gap", iids: null });
  });
});

describe("item list requests", () => {
  const none = { author: null, assignee: null, reviewer: null, state: "opened" as const };

  it("lists everything visible by status alone when no person is picked", () => {
    const issues = itemListRequest({ ...none, kind: "issue", reviewer: "sam", state: "all" });
    assert.deepEqual(issues.variables, { author: null, assignee: null, state: "all" });
    const mergeRequests = itemListRequest({ ...none, kind: "mr", state: "all" });
    assert.match(mergeRequests.query, /^\s*mergeRequests\(state: \$state, first: 50/m);
    assert.deepEqual(mergeRequests.variables, { state: "all" });
  });

  it("lists issues across projects by author and assignee", () => {
    const request = itemListRequest({ ...none, kind: "issue", assignee: "jo", state: "merged" });
    assert.match(
      request!.query,
      /issues\(authorUsername: \$author, assigneeUsernames: \$assignee, state: \$state/,
    );
    assert.deepEqual(request!.variables, { author: null, assignee: ["jo"], state: "closed" });
  });

  it("starts merge requests at the assignee, else the author, else the reviewer", () => {
    const assigned = itemListRequest({ ...none, kind: "mr", assignee: "jo", reviewer: "sam" });
    assert.match(
      assigned!.query,
      /mergeRequests: assignedMergeRequests\(authorUsername: \$author, reviewerUsername: \$reviewer, state: \$state/,
    );
    assert.deepEqual(assigned!.variables, { user: "jo", author: null, reviewer: "sam", state: "opened" });

    const authored = itemListRequest({ ...none, kind: "mr", author: "mira", state: "merged" });
    assert.match(
      authored!.query,
      /authoredMergeRequests\(assigneeUsername: \$assignee, reviewerUsername: \$reviewer/,
    );
    assert.deepEqual(authored!.variables, { user: "mira", assignee: null, reviewer: null, state: "merged" });

    const review = itemListRequest({ ...none, kind: "mr", reviewer: "jo", state: "all" });
    assert.match(
      review!.query,
      /reviewRequestedMergeRequests\(authorUsername: \$author, assigneeUsername: \$assignee/,
    );
    assert.deepEqual(review!.variables, { user: "jo", author: null, assignee: null, state: "all" });
  });
});

function handlersWith(fetchImpl: typeof fetch) {
  return createHandlers({
    secrets: { read: async () => "token", write: async () => {}, remove: async () => {} },
    fetch: fetchImpl,
    readHost: () => HOST,
    writeHost() {},
    clearHost() {},
  });
}

describe("saved queries", () => {
  beforeEach(() => {
    process.env.XDG_STATE_HOME = mkdtempSync(join(tmpdir(), "paseo-gitlab-queries-"));
  });

  it("saves, lists and deletes", () => {
    const handlers = handlersWith(fetch);
    const query = {
      kind: "mr" as const,
      projectPath: "g/p",
      search: "",
      state: "opened" as const,
      label: "",
      author: "me",
      assignee: "",
    };
    const { queries } = handlers.saveQuery({ ...query, name: "Mine" });
    assert.equal(queries.length, 1);
    assert.equal(queries[0]?.name, "Mine");
    assert.deepEqual(handlers.savedQueries().queries, queries);
    assert.deepEqual(handlers.deleteQuery({ id: queries[0]!.id }).queries, []);
  });
});

describe("item lists", () => {
  const row = {
    iid: "7",
    title: "Ship it",
    state: "merged",
    webUrl: `${HOST}/g/p/-/merge_requests/7`,
    reference: "g/p!7",
    updatedAt: "2026-12-01T00:00:00Z",
  };
  const filters = {
    kind: "mr" as const,
    author: "jo",
    assignee: null,
    reviewer: null,
    state: "merged" as const,
  };

  it("maps a person's and everyone's merge requests with their state", async () => {
    const calls: { query: string; variables: Record<string, unknown> }[] = [];
    const handlers = handlersWith((async (_url: string, init?: { body?: string }) => {
      const body = JSON.parse(init?.body ?? "{}") as { query: string; variables: Record<string, unknown> };
      calls.push(body);
      const list = { nodes: [row] };
      return Response.json({
        data: body.query.includes("user(") ? { user: { mergeRequests: list } } : { mergeRequests: list },
      });
    }) as unknown as typeof fetch);
    const mapped = (items: { reference: string; projectPath: string; state: string | null }[]) =>
      items.map((item) => [item.reference, item.projectPath, item.state]);
    assert.deepEqual(mapped((await handlers.items(filters)).items), [["g/p!7", "g/p", "merged"]]);
    assert.deepEqual(mapped((await handlers.items({ ...filters, author: null })).items), [
      ["g/p!7", "g/p", "merged"],
    ]);
    assert.deepEqual(
      calls.map((call) => call.variables),
      [{ user: "jo", assignee: null, reviewer: null, state: "merged" }, { state: "merged" }],
    );
    assert.deepEqual(await handlers.users({ search: "  " }), { users: [] });
    assert.equal(calls.length, 2);
  });

  it("asks for a person when the GitLab cannot list every merge request", async () => {
    const handlers = handlersWith((async () =>
      Response.json({
        errors: [{ message: "Field 'mergeRequests' doesn't exist on type 'Query'" }],
      })) as unknown as typeof fetch);
    await assert.rejects(handlers.items({ ...filters, author: null }), /GitLab 19\.3 or later/);
  });
});

describe("upload", () => {
  it("sends the file as multipart to the project's uploads and returns its Markdown", async () => {
    let seen: { url: string; file: File | null } | null = null;
    const handlers = handlersWith((async (url: string, init?: { body?: FormData }) => {
      seen = { url, file: (init?.body?.get("file") as File | null) ?? null };
      return Response.json({ markdown: "![shot](/uploads/abc/shot.png)" }, { status: 201 });
    }) as unknown as typeof fetch);
    const result = await handlers.upload({
      projectPath: "g/p",
      filename: "shot.png",
      contentType: "image/png",
      base64: Buffer.from([1, 2, 3]).toString("base64"),
    });
    assert.equal(result.markdown, "![shot](/uploads/abc/shot.png)");
    assert.equal(seen!.url, `${HOST}/api/v4/projects/g%2Fp/uploads`);
    assert.equal(seen!.file?.name, "shot.png");
    assert.equal(seen!.file?.size, 3);
  });
});

describe("formatSize", () => {
  it("picks a readable unit", () => {
    assert.equal(formatSize(512), "512 B");
    assert.equal(formatSize(2048), "2 KB");
    assert.equal(formatSize(5 * 1024 * 1024), "5.0 MB");
  });
});
