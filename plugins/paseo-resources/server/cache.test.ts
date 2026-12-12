import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { cachedSource, type CachedSourceOptions } from "./cache";

const settle = () => new Promise((resolve) => setImmediate(resolve));

/** A source on a clock the test moves; each load takes `duration` on it and returns its number. */
function setup(t: TestContext, options: Omit<CachedSourceOptions, "now">) {
  t.mock.method(console, "error", () => {});
  const state = { now: 0, calls: 0, duration: 0, fail: false };
  const source = cachedSource(
    "test",
    async () => {
      state.calls += 1;
      state.now += state.duration;
      if (state.fail) throw new Error("no answer");
      return state.calls;
    },
    { ...options, now: () => state.now },
  );
  return { source, state };
}

test("cache: serves the last value and refreshes it in the background once it's due", async (t) => {
  const { source, state } = setup(t, { maxAgeMs: 10_000 });
  assert.equal(await source.get(), 1);
  state.now += 9_000;
  assert.equal(await source.get(), 1);
  assert.equal(state.calls, 1);
  state.now += 2_000;
  assert.equal(await source.get(), 1, "the stale value, while the refresh runs");
  await settle();
  assert.equal(state.calls, 2);
  assert.equal(await source.get(), 2);
});

test("cache: one load at a time", async (t) => {
  const { source, state } = setup(t, { maxAgeMs: 10_000 });
  assert.deepEqual(await Promise.all([source.get(), source.get(), source.get()]), [1, 1, 1]);
  assert.equal(state.calls, 1);
});

test("cache: a slow load stretches the wait to five times its duration", async (t) => {
  // the NAS: `system df` took 29 s with a max age of 8 s, so a new one started as each ended
  const { source, state } = setup(t, { maxAgeMs: 8_000 });
  state.duration = 29_000;
  await source.get();
  assert.equal(source.status().maxAgeMs, 145_000);
  assert.equal(source.status().durationMs, 29_000);
  state.now += 144_000;
  await source.get();
  assert.equal(state.calls, 1, "not back to back");
  state.now += 1_000;
  await source.get();
  assert.equal(state.calls, 2);
});

test("cache: a failure waits twice the max age, doubling with each one up to the cap", async (t) => {
  const { source, state } = setup(t, { maxAgeMs: 10_000, maxBackoffMs: 60_000 });
  state.fail = true;
  assert.equal(await source.get(), undefined);
  assert.equal(source.status().error, "no answer");
  for (const wait of [20_000, 40_000, 60_000, 60_000]) {
    const calls = state.calls;
    state.now += wait - 1;
    await source.get();
    assert.equal(state.calls, calls, `no retry before ${wait} ms`);
    state.now += 1;
    await source.get();
    assert.equal(state.calls, calls + 1, `a retry after ${wait} ms`);
  }
  state.fail = false;
  state.now += 60_000;
  assert.equal(await source.get(), 6);
  assert.equal(source.status().error, null);
});

test("cache: a failed refresh keeps serving the last value", async (t) => {
  const { source, state } = setup(t, { maxAgeMs: 10_000 });
  await source.get();
  state.fail = true;
  state.now += 10_000;
  await source.get();
  await settle();
  assert.equal(await source.get(), 1);
  assert.equal(source.status().error, "no answer");
  assert.equal(source.status().nextAt, 30_000);
});

test("cache: the first get waits at most maxWaitMs", async () => {
  let release: (value: number) => void = () => {};
  const source = cachedSource("test", () => new Promise<number>((resolve) => (release = resolve)), {
    maxAgeMs: 1_000,
  });
  assert.equal(await source.get(10), undefined);
  assert.equal(source.status().running, true);
  release(5);
  await settle();
  assert.equal(await source.get(10), 5);
});

test("cache: request loads only when asked, and not again within the max age", async (t) => {
  const { source, state } = setup(t, { maxAgeMs: 600_000 });
  assert.equal(source.peek(), undefined);
  assert.equal(state.calls, 0);
  assert.equal(await source.request(1_000), 1);
  state.now += 599_000;
  assert.equal(await source.request(1_000), 1);
  assert.equal(state.calls, 1);
  state.now += 1_000;
  assert.equal(await source.request(1_000), 2);
});

test("cache: reload loads again although nothing is due", async (t) => {
  const { source, state } = setup(t, { maxAgeMs: 10_000 });
  await source.get();
  await source.reload(1_000);
  assert.equal(state.calls, 2);
  assert.equal(await source.get(), 2);
});
