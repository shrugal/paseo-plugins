import assert from "node:assert/strict";
import { test } from "node:test";
import {
  drawableImages,
  PromptImageIndex,
  type ReadTimeline,
  type TimelineItem,
  type TimelinePage,
  type TimelineRequest,
} from "../server/prompt-images";

const shot = { id: "upload_1", fileName: "shot.png", mimeType: "image/png", size: 10, path: "/u/1/shot.png" };
const drawn = { id: "upload_1", fileName: "shot.png", mimeType: "image/png", path: "/u/1/shot.png" };

/** An agent's timeline in memory: entry n has seq n + 1, and reads page like the daemon does. */
class FakeTimeline {
  epoch = "e1";
  items: TimelineItem[] = [];
  requests: TimelineRequest[] = [];

  constructor(count: number) {
    for (let index = 0; index < count; index++) this.items.push({ type: "assistant_message" });
  }

  prompt(seq: number, item: Omit<TimelineItem, "type">): void {
    this.items[seq - 1] = { type: "user_message", ...item };
  }

  read: ReadTimeline = async (_agentId, request) => {
    this.requests.push(request);
    const all = this.items.map((item, index) => ({ item, seq: index + 1 }));
    if (request.direction !== "tail" && request.cursor.epoch !== this.epoch) {
      // Like the daemon: a cursor from another epoch gets the tail instead.
      return this.page(all.slice(-request.limit), { reset: true, staleCursor: true });
    }
    const slice =
      request.direction === "tail"
        ? all.slice(-request.limit)
        : request.direction === "before"
          ? all.filter((entry) => entry.seq < request.cursor.seq).slice(-request.limit)
          : all.filter((entry) => entry.seq > request.cursor.seq).slice(0, request.limit);
    return this.page(slice);
  };

  private page(
    slice: { item: TimelineItem; seq: number }[],
    flags: Partial<TimelinePage> = {},
  ): TimelinePage {
    const first = slice[0]?.seq;
    const last = slice.at(-1)?.seq;
    return {
      epoch: this.epoch,
      reset: false,
      staleCursor: false,
      gap: false,
      hasOlder: first !== undefined && first > 1,
      hasNewer: last !== undefined && last < this.items.length,
      startCursor: first === undefined ? null : { epoch: this.epoch, seq: first },
      endCursor: last === undefined ? null : { epoch: this.epoch, seq: last },
      entries: slice.map(({ item }) => ({ item })),
      ...flags,
    };
  }
}

test("finds a prompt's images in the tail of the timeline", async () => {
  const timeline = new FakeTimeline(10);
  timeline.prompt(9, { messageId: "m9", clientMessageId: "c9", images: [shot] });
  const index = new PromptImageIndex({ pageSize: 5 });
  assert.deepEqual(await index.lookup(timeline.read, "a1", "m9"), { found: true, images: [drawn] });
  assert.deepEqual(await index.lookup(timeline.read, "a1", "c9"), { found: true, images: [drawn] });
  assert.equal(timeline.requests.length, 1);
});

test("reports a prompt without images as found with none", async () => {
  const timeline = new FakeTimeline(3);
  timeline.prompt(2, { messageId: "m2" });
  const index = new PromptImageIndex();
  assert.deepEqual(await index.lookup(timeline.read, "a1", "m2"), { found: true, images: [] });
});

test("pages back to an older prompt and remembers it", async () => {
  const timeline = new FakeTimeline(30);
  timeline.prompt(3, { messageId: "m3", images: [shot] });
  const index = new PromptImageIndex({ pageSize: 5 });
  assert.deepEqual(await index.lookup(timeline.read, "a1", "m3"), { found: true, images: [drawn] });
  assert.deepEqual(
    timeline.requests.map((request) => request.direction),
    ["tail", "before", "before", "before", "before", "before"],
  );
  timeline.requests = [];
  await index.lookup(timeline.read, "a1", "m3");
  assert.equal(timeline.requests.length, 0);
});

test("reads newer entries for a prompt sent after the last lookup", async () => {
  const timeline = new FakeTimeline(4);
  timeline.prompt(2, { messageId: "m2" });
  const index = new PromptImageIndex({ pageSize: 5 });
  await index.lookup(timeline.read, "a1", "m2");
  timeline.items.push({ type: "user_message", messageId: "m5", images: [shot] });
  timeline.requests = [];
  assert.deepEqual(await index.lookup(timeline.read, "a1", "m5"), { found: true, images: [drawn] });
  assert.deepEqual(timeline.requests, [{ direction: "after", cursor: { epoch: "e1", seq: 4 }, limit: 5 }]);
});

test("reports a prompt the daemon has not stored yet as not found", async () => {
  const timeline = new FakeTimeline(12);
  const index = new PromptImageIndex({ pageSize: 5 });
  assert.deepEqual(await index.lookup(timeline.read, "a1", "pending"), { found: false, images: [] });
  timeline.requests = [];
  assert.deepEqual(await index.lookup(timeline.read, "a1", "pending"), { found: false, images: [] });
  assert.deepEqual(
    timeline.requests.map((request) => request.direction),
    ["after"],
    "the whole timeline was read once, so a later miss only reads what is new",
  );
});

test("stops after the page limit and continues on the next lookup", async () => {
  const timeline = new FakeTimeline(50);
  timeline.prompt(1, { messageId: "m1", images: [shot] });
  const index = new PromptImageIndex({ pageSize: 5, maxPages: 4 });
  assert.equal((await index.lookup(timeline.read, "a1", "m1")).found, false);
  assert.equal(timeline.requests.length, 4);
  assert.equal((await index.lookup(timeline.read, "a1", "m1")).found, false);
  assert.equal((await index.lookup(timeline.read, "a1", "m1")).found, true);
});

test("starts over when the timeline was replaced", async () => {
  const timeline = new FakeTimeline(4);
  timeline.prompt(2, { messageId: "m2", images: [shot] });
  const index = new PromptImageIndex();
  assert.equal((await index.lookup(timeline.read, "a1", "m2")).images.length, 1);
  timeline.epoch = "e2";
  timeline.items = [{ type: "user_message", messageId: "n1", images: [shot] }];
  timeline.requests = [];
  assert.deepEqual(await index.lookup(timeline.read, "a1", "n1"), { found: true, images: [drawn] });
  assert.equal(timeline.requests.length, 1, "the stale read already returned the new tail");
  assert.deepEqual(await index.lookup(timeline.read, "a1", "m2"), { found: false, images: [] });
});

test("walks back from the new tail when the history changes during the walk", async () => {
  const timeline = new FakeTimeline(20);
  const index = new PromptImageIndex({ pageSize: 5, maxPages: 3 });
  assert.equal((await index.lookup(timeline.read, "a1", "m1")).found, false);
  const replacing: ReadTimeline = async (agentId, request) => {
    const page = await timeline.read(agentId, request);
    if (request.direction === "after") {
      // The history is replaced right after the lookup read what is new.
      timeline.epoch = "e2";
      timeline.prompt(18, { messageId: "m1", images: [shot] });
    }
    return page;
  };
  timeline.requests = [];
  assert.deepEqual(await index.lookup(replacing, "a1", "m1"), { found: true, images: [drawn] });
  assert.deepEqual(
    timeline.requests.map((request) => request.direction),
    ["after", "before"],
  );
});

test("reads a page too large for the transport again at half the size", async () => {
  const timeline = new FakeTimeline(10);
  timeline.prompt(9, { messageId: "m9", images: [shot] });
  const index = new PromptImageIndex({ pageSize: 8 });
  const small: ReadTimeline = async (agentId, request) => {
    if (request.limit > 2) {
      timeline.requests.push(request);
      throw new Error("Logical message too large");
    }
    return timeline.read(agentId, request);
  };
  assert.deepEqual(await index.lookup(small, "a1", "m9"), { found: true, images: [drawn] });
  assert.deepEqual(
    timeline.requests.map((request) => request.limit),
    [8, 4, 2],
  );
});

test("does not retry other errors", async () => {
  const index = new PromptImageIndex();
  let reads = 0;
  const failing: ReadTimeline = async () => {
    reads++;
    throw new Error("Agent not found");
  };
  await assert.rejects(index.lookup(failing, "a1", "m1"), /not found/);
  assert.equal(reads, 1);
});

test("lookups of one agent share their reads", async () => {
  const timeline = new FakeTimeline(20);
  timeline.prompt(18, { messageId: "m18" });
  timeline.prompt(19, { messageId: "m19" });
  const index = new PromptImageIndex({ pageSize: 5 });
  const results = await Promise.all([
    index.lookup(timeline.read, "a1", "m18"),
    index.lookup(timeline.read, "a1", "m19"),
  ]);
  assert.deepEqual(
    results.map((result) => result.found),
    [true, true],
  );
  assert.equal(timeline.requests.filter((request) => request.direction === "tail").length, 1);
});

test("a failed first read is not remembered", async () => {
  const timeline = new FakeTimeline(3);
  timeline.prompt(1, { messageId: "m1" });
  const index = new PromptImageIndex();
  const failing: ReadTimeline = async () => {
    throw new Error("daemon unavailable");
  };
  await assert.rejects(index.lookup(failing, "a1", "m1"), /unavailable/);
  assert.equal((await index.lookup(timeline.read, "a1", "m1")).found, true);
});

test("keeps only images it can draw", () => {
  const item: TimelineItem = {
    type: "user_message",
    images: [shot, { ...shot, path: "" }, { ...shot, mimeType: "application/pdf" }],
  };
  assert.deepEqual(drawableImages(item), [drawn]);
});
