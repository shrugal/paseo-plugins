import assert from "node:assert/strict";
import { test } from "node:test";
import { REMOVED, Scope, settingsKey, type Entry } from "../server/entries";
import { emptyState, Replica } from "../server/replica";
import { DEMO, DEMO_SETTINGS, gitPlugin, registryPlugin, settings, snapshot } from "./helpers";

const everything = new Scope({ plugins: [], settings: [] });

function replica(host: string, now = () => 1000, removalDelayMs = 0): Replica {
  return new Replica(emptyState(host), now, removalDelayMs);
}

test("what a host has when sync starts gets the genesis stamp", () => {
  const a = replica("a");
  const changed = a.scan(snapshot({ [DEMO]: gitPlugin("r1") }), everything);
  assert.equal(changed.length, 1);
  assert.deepEqual(changed[0]!.stamp, { time: -1000, counter: 0, host: "a" });
});

test("a joining host adopts the network's version instead of publishing its own", () => {
  const a = replica("a");
  a.scan(snapshot({}), everything);
  a.scan(snapshot({ [DEMO]: gitPlugin("r2") }), everything);
  const b = replica("b");
  b.scan(snapshot({ [DEMO]: gitPlugin("r1") }), everything);
  b.receive(a.all());
  assert.deepEqual(b.entry(DEMO)!.value, gitPlugin("r2"));
  assert.deepEqual(
    b.pending(snapshot({ [DEMO]: gitPlugin("r1") }), everything).map((entry) => entry.value),
    [gitPlugin("r2")],
  );
});

test("a local change after the first scan is stamped and published", () => {
  let now = 1000;
  const a = replica("a", () => now);
  a.scan(snapshot({ [DEMO]: gitPlugin("r1") }), everything);
  now = 2000;
  const changed = a.scan(snapshot({ [DEMO]: gitPlugin("r1", false) }), everything);
  assert.equal(changed.length, 1);
  assert.deepEqual(changed[0]!.stamp, { time: 2000, counter: 0, host: "a" });
  assert.deepEqual(a.scan(snapshot({ [DEMO]: gitPlugin("r1", false) }), everything), []);
});

test("an applied remote entry is not published again", () => {
  const b = replica("b");
  b.scan(snapshot({ [DEMO]: gitPlugin("r1") }), everything);
  b.receive([{ key: DEMO, stamp: { time: 5000, counter: 0, host: "a" }, value: gitPlugin("r2") }]);
  assert.deepEqual(b.scan(snapshot({ [DEMO]: gitPlugin("r1") }), everything), []);
  assert.deepEqual(b.scan(snapshot({ [DEMO]: gitPlugin("r2") }), everything), []);
  assert.deepEqual(b.pending(snapshot({ [DEMO]: gitPlugin("r2") }), everything), []);
});

test("an update that lands on another revision is published, so hosts converge on it", () => {
  const b = replica("b", () => 6000);
  b.scan(snapshot({ [DEMO]: registryPlugin("1.0.0") }), everything);
  b.receive([{ key: DEMO, stamp: { time: 5000, counter: 0, host: "a" }, value: registryPlugin("1.1.0") }]);
  const changed = b.scan(snapshot({ [DEMO]: registryPlugin("1.2.0") }), everything);
  assert.deepEqual(
    changed.map((entry) => entry.value),
    [registryPlugin("1.2.0")],
  );
});

test("removing a plugin publishes a removal that other hosts apply", () => {
  const a = replica("a", () => 3000);
  a.scan(snapshot({ [DEMO]: gitPlugin("r1") }), everything);
  const removal = a.scan(snapshot({}), everything);
  assert.deepEqual(
    removal.map((entry) => entry.value),
    [REMOVED],
  );
  const b = replica("b");
  b.scan(snapshot({ [DEMO]: gitPlugin("r1") }), everything);
  b.receive(removal);
  assert.equal(b.pending(snapshot({ [DEMO]: gitPlugin("r1") }), everything).length, 1);
  assert.deepEqual(b.scan(snapshot({}), everything), []);
  assert.deepEqual(b.pending(snapshot({}), everything), []);
});

test("an uninstall waits before it is sent, also across a restart, and is not undone meanwhile", () => {
  let time = 3000;
  const a = replica("a", () => time, 60_000);
  a.scan(snapshot({ [DEMO]: gitPlugin("r1") }), everything);
  assert.deepEqual(a.scan(snapshot({}), everything), []);
  assert.deepEqual([...a.waitingRemovals()], [[DEMO, 63_000]]);
  assert.deepEqual(a.pending(snapshot({}), everything), []);
  time = 62_000;
  const restarted = new Replica(JSON.parse(JSON.stringify(a.state())), () => time, 60_000);
  assert.deepEqual(restarted.scan(snapshot({}), everything), []);
  time = 63_000;
  assert.deepEqual(
    restarted.scan(snapshot({}), everything).map((entry) => entry.value),
    [REMOVED],
  );
  assert.equal(restarted.waitingRemovals().size, 0);
});

test("a plugin installed again while its uninstall waits is never sent as removed", () => {
  const uninstalled = () => {
    const a = replica("a", () => 3000, 60_000);
    a.scan(snapshot({ [DEMO]: gitPlugin("r1") }), everything);
    a.scan(snapshot({}), everything);
    return a;
  };
  const folder = uninstalled();
  assert.deepEqual(folder.scan(snapshot({}), new Scope({ plugins: [], settings: [] }, ["demo"])), []);
  assert.equal(folder.waitingRemovals().size, 0);
  assert.deepEqual(folder.entry(DEMO)?.value, gitPlugin("r1"));

  const same = uninstalled();
  assert.deepEqual(same.scan(snapshot({ [DEMO]: gitPlugin("r1") }), everything), []);
  assert.equal(same.waitingRemovals().size, 0);

  const other = uninstalled();
  assert.deepEqual(
    other.scan(snapshot({ [DEMO]: registryPlugin("1.0.0") }), everything).map((entry) => entry.value),
    [registryPlugin("1.0.0")],
  );
});

test("a newer version from another host wins over an uninstall that still waits", () => {
  const a = replica("a", () => 3000, 60_000);
  a.scan(snapshot({ [DEMO]: gitPlugin("r1") }), everything);
  a.scan(snapshot({}), everything);
  a.receive([{ key: DEMO, stamp: { time: 4000, counter: 0, host: "b" }, value: gitPlugin("r2") }]);
  assert.deepEqual(a.scan(snapshot({}), everything), []);
  assert.deepEqual(
    a.pending(snapshot({}), everything).map((entry) => entry.value),
    [gitPlugin("r2")],
  );
});

test("a plugin another host added is installed here, not published as removed", () => {
  const b = replica("b");
  b.scan(snapshot({}), everything);
  b.receive([{ key: DEMO, stamp: { time: 5000, counter: 0, host: "a" }, value: gitPlugin("r1") }]);
  assert.deepEqual(b.scan(snapshot({}), everything), []);
  assert.deepEqual(
    b.pending(snapshot({}), everything).map((entry) => entry.key),
    [DEMO],
  );
});

test("settings wait until their plugin is installed, then come after it", () => {
  const b = replica("b");
  b.scan(snapshot({}), everything);
  b.receive([
    { key: DEMO_SETTINGS, stamp: { time: 5000, counter: 1, host: "a" }, value: settings({ theme: "dark" }) },
    { key: DEMO, stamp: { time: 5000, counter: 0, host: "a" }, value: gitPlugin("r1") },
  ]);
  assert.deepEqual(
    b.pending(snapshot({}), everything).map((entry) => entry.key),
    [DEMO],
  );
  assert.deepEqual(
    b.pending(snapshot({ [DEMO]: gitPlugin("r1") }), everything).map((entry) => entry.key),
    [DEMO_SETTINGS],
  );
});

test("settings that reappear after a reinstall adopt the network's values", () => {
  let now = 1000;
  const b = replica("b", () => now);
  b.scan(snapshot({ [DEMO]: gitPlugin("r1"), [DEMO_SETTINGS]: settings({ theme: "dark" }) }), everything);
  b.scan(snapshot({}), everything);
  now = 2000;
  b.receive([
    { key: DEMO, stamp: { time: 1500, counter: 0, host: "a" }, value: gitPlugin("r1") },
    { key: DEMO_SETTINGS, stamp: { time: 1500, counter: 0, host: "a" }, value: settings({ theme: "light" }) },
  ]);
  const local = snapshot({ [DEMO]: gitPlugin("r1"), [DEMO_SETTINGS]: settings({ theme: "default" }) });
  assert.deepEqual(b.scan(local, everything), []);
  assert.deepEqual(
    b.pending(local, everything).map((entry) => entry.key),
    [DEMO_SETTINGS],
  );
});

test("an excluded plugin is neither published nor applied", () => {
  const scope = new Scope({ plugins: ["demo"], settings: [] });
  const b = replica("b");
  assert.deepEqual(b.scan(snapshot({ [DEMO]: gitPlugin("r1") }), scope), []);
  b.receive([{ key: DEMO, stamp: { time: 5000, counter: 0, host: "a" }, value: REMOVED }]);
  assert.deepEqual(b.pending(snapshot({ [DEMO]: gitPlugin("r1") }), scope), []);
});

test("an excluded settings group is neither published nor applied", () => {
  const scope = new Scope({ plugins: [], settings: ["demo/prefs"] });
  const b = replica("b");
  const local = snapshot({ [DEMO]: gitPlugin("r1"), [DEMO_SETTINGS]: settings({ theme: "dark" }) });
  assert.deepEqual(
    b.scan(local, scope).map((entry) => entry.key),
    [DEMO],
  );
  b.receive([{ key: DEMO_SETTINGS, stamp: { time: 5000, counter: 0, host: "a" }, value: settings({}) }]);
  assert.deepEqual(b.pending(local, scope), []);
});

test("a plugin whose settings all stay here syncs, but none of its settings groups do", () => {
  const scope = new Scope({ plugins: [], settings: ["demo/*"] });
  const later = settingsKey("demo", "later");
  const b = replica("b");
  const local = snapshot({
    [DEMO]: gitPlugin("r1"),
    [DEMO_SETTINGS]: settings({ theme: "dark" }),
    [later]: settings({ added: true }),
  });
  assert.deepEqual(
    b.scan(local, scope).map((entry) => entry.key),
    [DEMO],
  );
  b.receive([
    { key: DEMO, stamp: { time: 5000, counter: 0, host: "a" }, value: gitPlugin("r2") },
    { key: DEMO_SETTINGS, stamp: { time: 5000, counter: 0, host: "a" }, value: settings({}) },
    { key: later, stamp: { time: 5000, counter: 0, host: "a" }, value: settings({}) },
  ]);
  assert.deepEqual(
    b.pending(local, scope).map((entry) => entry.key),
    [DEMO],
  );
  assert.equal(scope.keepsAllSettings("demo"), true);
  assert.equal(scope.keepsAllSettings("other"), false);
});

test("a host that keeps all of a plugin's settings still counts as syncing the plugin", () => {
  const a = replica("a");
  a.receive([replica("b").announce(new Scope({ plugins: [], settings: ["demo/*"] }).rules())!]);
  assert.equal(a.syncedElsewhere(DEMO), true);
  assert.equal(a.syncedElsewhere(DEMO_SETTINGS), false);
});

test("an excluded field keeps its local value and never triggers a sync", () => {
  let now = 1000;
  const scope = new Scope({ plugins: [], settings: ["demo/prefs.path"] });
  const a = replica("a", () => now);
  a.scan(
    snapshot({ [DEMO]: gitPlugin("r1"), [DEMO_SETTINGS]: settings({ theme: "dark", path: "/a" }) }),
    scope,
  );
  a.receive([
    {
      key: DEMO_SETTINGS,
      stamp: { time: 1500, counter: 0, host: "b" },
      value: settings({ theme: "dark", path: "/b" }),
    },
  ]);
  now = 2000;
  const onlyPath = a.scan(
    snapshot({ [DEMO]: gitPlugin("r1"), [DEMO_SETTINGS]: settings({ theme: "dark", path: "/a2" }) }),
    scope,
  );
  assert.deepEqual(onlyPath, []);
  const theme = a.scan(
    snapshot({ [DEMO]: gitPlugin("r1"), [DEMO_SETTINGS]: settings({ theme: "light", path: "/a2" }) }),
    scope,
  );
  assert.deepEqual(
    theme.map((entry) => entry.value),
    [settings({ theme: "light", path: "/b" })],
  );
  assert.deepEqual(
    scope.apply(DEMO_SETTINGS, settings({ theme: "blue", path: "/c" }), settings({ path: "/a2" })),
    {
      version: 1,
      values: { theme: "blue", path: "/a2" },
    },
  );
});

test("a plugin turned back on keeps this host's version when no other host syncs it", () => {
  const off = new Scope({ plugins: ["demo"], settings: [] });
  const a = replica("a");
  const b = replica("b");
  a.scan(snapshot({ [DEMO]: gitPlugin("r1") }), everything);
  a.receive([b.announce(off.rules())!]);
  a.scan(snapshot({ [DEMO]: gitPlugin("r1") }), off);
  const changed = a.scan(snapshot({ [DEMO]: gitPlugin("r2") }), everything);
  assert.deepEqual(
    changed.map((entry) => entry.value),
    [gitPlugin("r2")],
  );
  assert.ok(changed[0]!.stamp.time > 0);
});

test("a plugin turned back on takes the shared version while another host syncs it", () => {
  const off = new Scope({ plugins: ["demo"], settings: [] });
  const a = replica("a");
  const b = replica("b");
  a.scan(snapshot({ [DEMO]: gitPlugin("r1") }), everything);
  a.receive([b.announce(everything.rules())!]);
  a.scan(snapshot({ [DEMO]: gitPlugin("r1") }), off);
  assert.deepEqual(a.scan(snapshot({ [DEMO]: gitPlugin("r2") }), everything), []);
  assert.deepEqual(
    a.pending(snapshot({ [DEMO]: gitPlugin("r2") }), everything).map((entry) => entry.value),
    [gitPlugin("r1")],
  );
});

test("a plugin removed while off is installed again when turned back on, even with no other host", () => {
  const off = new Scope({ plugins: ["demo"], settings: [] });
  const a = replica("a");
  const b = replica("b");
  a.scan(snapshot({ [DEMO]: gitPlugin("r1") }), everything);
  a.receive([b.announce(off.rules())!]);
  a.scan(snapshot({ [DEMO]: gitPlugin("r1") }), off);
  assert.deepEqual(a.scan(snapshot({}), everything), []);
  assert.deepEqual(
    a.pending(snapshot({}), everything).map((entry) => entry.value),
    [gitPlugin("r1")],
  );
});

test("a host is announced again only when its rules change or a day passed", () => {
  const day = 86_400_000;
  let now = day;
  const a = replica("a", () => now);
  assert.ok(a.announce(["demo"]));
  assert.equal(a.announce(["demo"]), null);
  assert.deepEqual(a.announce([])?.value, { excluded: [] });
  now += day + 1;
  assert.ok(a.announce([]));
});

test("hosts not heard from in 30 days no longer count and are pruned", () => {
  const day = 86_400_000;
  let now = day;
  const a = replica("a", () => now);
  const b = replica("b", () => now);
  a.receive([b.announce([])!]);
  assert.equal(a.syncedElsewhere(DEMO), true);
  now += 31 * day;
  assert.equal(a.syncedElsewhere(DEMO), false);
  a.prune(90 * day);
  assert.equal(a.entry("host/b"), undefined);
});

test("only newer stamps replace an entry", () => {
  const a = replica("a");
  const newer: Entry = { key: DEMO, stamp: { time: 10, counter: 0, host: "b" }, value: gitPlugin("r2") };
  const older: Entry = { key: DEMO, stamp: { time: 5, counter: 0, host: "c" }, value: gitPlugin("r1") };
  assert.equal(a.receive([newer]).length, 1);
  assert.equal(a.receive([older]).length, 0);
  assert.equal(a.receive([newer]).length, 0);
  assert.deepEqual(a.entry(DEMO)!.value, gitPlugin("r2"));
});

test("a digest asks only for what is missing or newer", () => {
  const a = replica("a");
  a.receive([
    { key: DEMO, stamp: { time: 10, counter: 0, host: "b" }, value: gitPlugin("r2") },
    { key: DEMO_SETTINGS, stamp: { time: 10, counter: 0, host: "b" }, value: settings({}) },
  ]);
  const newer = a.newerThan({
    [DEMO]: { time: 10, counter: 0, host: "b" },
    [DEMO_SETTINGS]: { time: 9, counter: 0, host: "b" },
  });
  assert.deepEqual(
    newer.map((entry) => entry.key),
    [DEMO_SETTINGS],
  );
});

test("old removals are pruned, recent ones kept", () => {
  const day = 86_400_000;
  const a = replica("a", () => 100 * day);
  a.receive([
    { key: DEMO, stamp: { time: 5 * day, counter: 0, host: "b" }, value: REMOVED },
    { key: "plugin/recent", stamp: { time: 50 * day, counter: 0, host: "b" }, value: REMOVED },
  ]);
  a.prune(90 * day);
  assert.equal(a.entry(DEMO), undefined);
  assert.ok(a.entry("plugin/recent"));
});

test("publishing this host's setup overrides the network", () => {
  const b = replica("b", () => 9000);
  const local = snapshot({ [DEMO]: gitPlugin("r1") });
  b.scan(local, everything);
  b.receive([{ key: DEMO, stamp: { time: 5000, counter: 0, host: "a" }, value: gitPlugin("r2") }]);
  const published = b.publishAll(local, everything);
  assert.deepEqual(
    published.map((entry) => entry.value),
    [gitPlugin("r1")],
  );
  assert.deepEqual(b.pending(local, everything), []);
});

test("state survives a save and load", () => {
  const a = replica("a");
  a.scan(snapshot({ [DEMO]: gitPlugin("r1") }), everything);
  const loaded = new Replica(JSON.parse(JSON.stringify(a.state())));
  assert.deepEqual(loaded.state(), a.state());
});

test("settings a plugin stored differently count as applied until they or the entry change", () => {
  const plugin = gitPlugin("r1");
  const before = snapshot({ [DEMO]: plugin, [DEMO_SETTINGS]: settings({ theme: "dark" }) });
  const stored = settings({ theme: "light", tools: true });
  const after = snapshot({ [DEMO]: plugin, [DEMO_SETTINGS]: stored });
  const entry = {
    key: DEMO_SETTINGS,
    stamp: { time: 5000, counter: 0, host: "b" },
    value: settings({ theme: "light" }),
  };
  const a = replica("a");
  a.scan(before, everything);
  a.receive([entry]);
  assert.equal(a.pending(before, everything).length, 1);
  a.settle(entry, stored, everything);
  const restarted = new Replica(JSON.parse(JSON.stringify(a.state())), () => 1000);
  assert.deepEqual(restarted.scan(after, everything), []);
  assert.deepEqual(restarted.pending(after, everything), []);

  // A field that was kept on this host when the entry was applied is applied once it syncs again.
  const keeping = new Scope({ plugins: [], settings: ["demo/prefs.theme"] });
  const kept = replica("a");
  kept.scan(before, keeping);
  kept.receive([entry]);
  const keptStored = settings({ theme: "dark", tools: true });
  kept.settle(entry, keptStored, keeping);
  const keptAfter = snapshot({ [DEMO]: plugin, [DEMO_SETTINGS]: keptStored });
  assert.deepEqual(kept.pending(keptAfter, keeping), []);
  assert.equal(kept.pending(keptAfter, everything).length, 1);

  restarted.receive([{ ...entry, stamp: { ...entry.stamp, time: 6000 }, value: settings({ theme: "red" }) }]);
  assert.equal(restarted.pending(after, everything).length, 1);
  const changed = snapshot({ [DEMO]: plugin, [DEMO_SETTINGS]: settings({ theme: "blue", tools: true }) });
  assert.deepEqual(
    restarted.scan(changed, everything).map((item) => item.value),
    [settings({ theme: "blue", tools: true })],
  );
});
