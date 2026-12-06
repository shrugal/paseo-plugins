import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { readPromptImage, uploadsRoot } from "../server/images";

let base: string;
let root: string;

before(async () => {
  base = await mkdtemp(join(tmpdir(), "prompt-bubble-"));
  root = join(base, "uploads");
  await mkdir(join(root, "upload_1"), { recursive: true });
  await writeFile(join(root, "upload_1", "shot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await writeFile(join(root, "upload_1", "notes.txt"), "secret");
  await writeFile(join(base, "outside.png"), Buffer.from([1, 2, 3]));
  await symlink(join(base, "outside.png"), join(root, "upload_1", "link.png"));
});

after(async () => {
  await rm(base, { recursive: true, force: true });
});

test("reads an uploaded image as a data URI", async () => {
  const result = await readPromptImage(join(root, "upload_1", "shot.png"), { root });
  assert.equal(result.dataUri, "data:image/png;base64,iVBORw==");
});

test("refuses files outside the uploads folder", async () => {
  await assert.rejects(readPromptImage(join(base, "outside.png"), { root }), /uploaded to Paseo/);
  await assert.rejects(readPromptImage(join(root, "..", "outside.png"), { root }), /uploaded to Paseo/);
});

test("refuses a link that leads out of the uploads folder", async () => {
  await assert.rejects(readPromptImage(join(root, "upload_1", "link.png"), { root }), /uploaded to Paseo/);
});

test("refuses files that are not images", async () => {
  await assert.rejects(
    readPromptImage(join(root, "upload_1", "notes.txt"), { root }),
    /not shown as an image/,
  );
});

test("refuses relative paths and the folder itself", async () => {
  await assert.rejects(readPromptImage("upload_1/shot.png", { root }), /absolute/);
  await assert.rejects(readPromptImage(root, { root }), /uploaded to Paseo/);
});

test("refuses images over the size limit", async () => {
  await assert.rejects(
    readPromptImage(join(root, "upload_1", "shot.png"), { root, maxBytes: 2 }),
    /too large/,
  );
});

test("uploadsRoot follows PASEO_HOME", () => {
  assert.equal(uploadsRoot({ PASEO_HOME: "/srv/paseo" }), join("/srv/paseo", "uploads"));
});
