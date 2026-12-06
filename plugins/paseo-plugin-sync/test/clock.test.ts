import assert from "node:assert/strict";
import { test } from "node:test";
import { compareStamps, genesisStamp, HybridClock } from "../server/clock";

test("stamps from a stopped wall clock still increase", () => {
  const clock = new HybridClock("a", null, () => 1000);
  const first = clock.tick();
  const second = clock.tick();
  assert.deepEqual(first, { time: 1000, counter: 0, host: "a" });
  assert.deepEqual(second, { time: 1000, counter: 1, host: "a" });
  assert.ok(compareStamps(second, first) > 0);
});

test("a later wall clock resets the counter", () => {
  let now = 1000;
  const clock = new HybridClock("a", null, () => now);
  clock.tick();
  clock.tick();
  now = 2000;
  assert.deepEqual(clock.tick(), { time: 2000, counter: 0, host: "a" });
});

test("after seeing a stamp from a clock that runs ahead, local stamps come after it", () => {
  const clock = new HybridClock("a", null, () => 1000);
  const remote = { time: 5000, counter: 3, host: "b" };
  clock.observe(remote);
  assert.ok(compareStamps(clock.tick(), remote) > 0);
});

test("the clock resumes from its saved position", () => {
  const clock = new HybridClock("a", { time: 9000, counter: 4 }, () => 1000);
  assert.deepEqual(clock.tick(), { time: 9000, counter: 5, host: "a" });
});

test("equal times and counters are ordered by host; existing setups come first, earliest start winning", () => {
  assert.ok(compareStamps({ time: 1, counter: 0, host: "a" }, { time: 1, counter: 0, host: "b" }) < 0);
  assert.equal(compareStamps({ time: 1, counter: 0, host: "a" }, { time: 1, counter: 0, host: "a" }), 0);
  assert.ok(compareStamps(genesisStamp("z", 1000), { time: 1, counter: 0, host: "a" }) < 0);
  assert.ok(compareStamps(genesisStamp("a", 2000), genesisStamp("b", 1000)) < 0);
});
