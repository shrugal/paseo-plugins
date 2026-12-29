import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { emptyState } from "../server/replica";
import { StateFile, writeJson } from "../server/store";

/** A path that cannot be replaced, because a directory is in the way. */
async function blockedFile(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "plugin-sync-store-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "state.json");
  await mkdir(file);
  return { directory, file };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("a state that cannot be saved is kept and saved later, without ending the plugin", async (t) => {
  const { directory, file } = await blockedFile(t);
  const errors = t.mock.method(console, "error", () => undefined);
  const store = new StateFile(file, 20);
  store.save(emptyState("a"));
  while (errors.mock.callCount() === 0) await wait(10);
  await rmdir(file);
  for (;;) {
    const saved = await readFile(file, "utf8").catch(() => null);
    if (saved) {
      assert.deepEqual(JSON.parse(saved), emptyState("a"));
      break;
    }
    await wait(10);
  }
  await store.flush();
  assert.deepEqual(await readdir(directory), ["state.json"]);
});

test("stopping saves a state that could not be saved before", async (t) => {
  const { file } = await blockedFile(t);
  const errors = t.mock.method(console, "error", () => undefined);
  const store = new StateFile(file, 60_000);
  store.save(emptyState("a"));
  while (errors.mock.callCount() === 0) await wait(10);
  await rmdir(file);
  await store.flush();
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), emptyState("a"));
});

test(
  "a file that is busy for a moment is still replaced",
  { skip: process.platform !== "win32" && "only Windows reports a busy file" },
  async (t) => {
    const { file } = await blockedFile(t);
    const writing = writeJson(file, { saved: true });
    await wait(60);
    await rmdir(file);
    await writing;
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { saved: true });
  },
);
