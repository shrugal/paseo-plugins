import assert from "node:assert/strict";
import { test } from "node:test";
import { toPromptBubble, type UserMessageItem } from "../client/transform";

const image = {
  id: "upload_1",
  fileName: "shot.png",
  mimeType: "image/png",
  size: 10,
  path: "/uploads/upload_1/shot.png",
};

test("claims a prompt with text and images", () => {
  const item: UserMessageItem = {
    type: "user_message",
    text: "See **this**",
    messageId: "m1",
    images: [image],
  };
  assert.deepEqual(toPromptBubble(item), {
    items: [
      {
        type: "plugin",
        kind: "prompt-bubble",
        version: 1,
        data: {
          text: "See **this**",
          images: [{ id: "upload_1", fileName: "shot.png", mimeType: "image/png", path: image.path }],
          messageId: "m1",
        },
      },
    ],
  });
});

test("claims a text prompt without images and keeps its id for the image lookup", () => {
  assert.deepEqual(
    toPromptBubble({ type: "user_message", text: "hi", messageId: "m1", clientMessageId: "c1" })?.items[0]
      ?.data,
    { text: "hi", images: [], messageId: "m1" },
  );
  assert.deepEqual(
    toPromptBubble({ type: "user_message", text: "hi", clientMessageId: "c1" })?.items[0]?.data,
    {
      text: "hi",
      images: [],
      messageId: "c1",
    },
  );
  assert.deepEqual(toPromptBubble({ type: "user_message", text: "hi" })?.items[0]?.data, {
    text: "hi",
    images: [],
  });
});

test("claims an image-only prompt", () => {
  const result = toPromptBubble({ type: "user_message", text: "", images: [image] });
  assert.equal(result?.items.length, 1);
});

test("leaves an empty prompt to Paseo", () => {
  assert.equal(toPromptBubble({ type: "user_message", text: "  " }), undefined);
});

test("leaves a prompt with an unknown field to Paseo", () => {
  const item = {
    type: "user_message",
    text: "hi",
    attachments: [{ type: "github_issue" }],
  } as UserMessageItem;
  assert.equal(toPromptBubble(item), undefined);
});

test("ignores unknown fields that are empty", () => {
  const item = { type: "user_message", text: "hi", attachments: [] } as UserMessageItem;
  assert.equal(toPromptBubble(item)?.items.length, 1);
});

test("leaves a prompt with an image it cannot load to Paseo", () => {
  const noPath = { ...image, path: "" };
  assert.equal(toPromptBubble({ type: "user_message", text: "hi", images: [noPath] }), undefined);
  const notImage = { ...image, mimeType: "application/pdf" };
  assert.equal(toPromptBubble({ type: "user_message", text: "hi", images: [notImage] }), undefined);
});
