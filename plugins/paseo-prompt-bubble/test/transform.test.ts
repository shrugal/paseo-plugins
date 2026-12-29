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

test("claims a text prompt without images and keeps its ids", () => {
  assert.deepEqual(
    toPromptBubble({ type: "user_message", text: "hi", messageId: "m1", clientMessageId: "c1" })?.items[0]
      ?.data,
    { text: "hi", images: [], messageId: "m1", clientMessageId: "c1" },
  );
  assert.deepEqual(
    toPromptBubble({ type: "user_message", text: "hi", clientMessageId: "c1" })?.items[0]?.data,
    {
      text: "hi",
      images: [],
      clientMessageId: "c1",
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

test("leaves a prompt with an upload that is not an image to Paseo", () => {
  const notImage = { ...image, mimeType: "application/pdf" };
  assert.equal(toPromptBubble({ type: "user_message", text: "hi", images: [notImage] }), undefined);
});

test("claims a prompt whose image has no path yet", () => {
  const noPath = { ...image, path: "" };
  const data = toPromptBubble({ type: "user_message", text: "hi", images: [noPath] })?.items[0]?.data;
  assert.deepEqual(data, {
    text: "hi",
    images: [{ id: "upload_1", fileName: "shot.png", mimeType: "image/png", path: "" }],
  });
});

test("claims a prompt with an author and keeps who it is", () => {
  const author = { accountId: "owner", label: "Owner", avatarRevision: null };
  assert.deepEqual(toPromptBubble({ type: "user_message", text: "hi", author })?.items[0]?.data, {
    text: "hi",
    images: [],
    author: { accountId: "owner", label: "Owner" },
  });
});

test("shows a dictated prompt without the wrapper Paseo adds", () => {
  const spoken =
    "<spoken-input>\nhello there\n</spoken-input>\n<instruction>This message was spoken by the user. Respond using the speak tool only.</instruction>";
  assert.deepEqual(toPromptBubble({ type: "user_message", text: spoken })?.items[0]?.data, {
    text: "hello there",
    images: [],
  });
  const quoted = "What does <spoken-input>x</spoken-input> do?";
  assert.deepEqual(toPromptBubble({ type: "user_message", text: quoted })?.items[0]?.data, {
    text: quoted,
    images: [],
  });
});
