import assert from "node:assert/strict";
import { test } from "node:test";
import { findPromptImages, type TimelinePage } from "../client/prompt-images";

const image = { id: "upload_1", fileName: "a.png", mimeType: "image/png", path: "/uploads/a.png" };

function pagesOf(...pages: TimelinePage["entries"][]) {
  const seen = { count: 0 };
  async function* walk(): AsyncGenerator<TimelinePage> {
    for (const entries of pages) {
      seen.count++;
      yield { entries };
    }
  }
  return { seen, pages: walk() };
}

test("finds a prompt by either id and stops reading there", async () => {
  for (const id of ["m1", "c1"]) {
    const { seen, pages } = pagesOf(
      [{ item: { type: "assistant_message", messageId: id } }],
      [{ item: { type: "user_message", messageId: "m1", clientMessageId: "c1", images: [image] } }],
      [],
    );
    assert.deepEqual(await findPromptImages(pages, [id]), [image]);
    assert.equal(seen.count, 2);
  }
});

test("a prompt that is not stored yet is null, one without images is empty", async () => {
  const other = { item: { type: "user_message", messageId: "m2" } };
  assert.equal(await findPromptImages(pagesOf([other]).pages, ["m1"]), null);
  assert.deepEqual(await findPromptImages(pagesOf([other]).pages, ["m2"]), []);
});

test("gives up after ten pages", async () => {
  const { seen, pages } = pagesOf(...Array.from({ length: 12 }, () => []));
  assert.equal(await findPromptImages(pages, ["m1"]), null);
  assert.equal(seen.count, 10);
});
