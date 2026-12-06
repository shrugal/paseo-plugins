import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalJson, isRemoved, parseKey, Scope, type Entry, type JsonValue } from "../server/entries";
import { emptyState, Replica } from "../server/replica";
import { DEMO, DEMO_SETTINGS, gitPlugin, settings } from "./helpers";

const scope = new Scope({ plugins: [], settings: [] });

class Host {
  readonly name: string;
  readonly replica: Replica;
  readonly local = new Map<string, JsonValue>();
  readonly links: Host[] = [];

  constructor(name: string, clock: { now: number }) {
    this.name = name;
    this.replica = new Replica(emptyState(name), () => clock.now);
  }

  scan(): Entry[] {
    return this.replica.scan(this.local, scope);
  }

  applyPending(): void {
    for (let pass = 0; pass < 3; pass += 1) {
      const pending = this.replica.pending(this.local, scope);
      if (pending.length === 0) return;
      for (const entry of pending) {
        const parsed = parseKey(entry.key);
        if (!isRemoved(entry.value)) {
          this.local.set(entry.key, scope.apply(entry.key, entry.value, this.local.get(entry.key)));
          continue;
        }
        this.local.delete(entry.key);
        if (parsed?.type !== "plugin") continue;
        for (const key of [...this.local.keys()]) {
          if (key.startsWith(`settings/${parsed.pluginId}/`)) this.local.delete(key);
        }
      }
    }
  }
}

function link(a: Host, b: Host): void {
  a.links.push(b);
  b.links.push(a);
}

function run(origin: Host, entries: Entry[]): number {
  const queue: { from: Host; to: Host; entries: Entry[] }[] = origin.links.map((to) => ({
    from: origin,
    to,
    entries,
  }));
  let deliveries = 0;
  while (queue.length > 0) {
    const { from, to, entries: batch } = queue.shift()!;
    deliveries += 1;
    assert.ok(deliveries < 100, "gossip did not stop");
    const accepted = to.replica.receive(batch);
    if (accepted.length === 0) continue;
    to.applyPending();
    assert.deepEqual(to.scan(), [], `${to.name} echoed an applied change`);
    for (const next of to.links) if (next !== from) queue.push({ from: to, to: next, entries: accepted });
  }
  return deliveries;
}

function view(host: Host): string {
  return canonicalJson(Object.fromEntries([...host.local].sort(([a], [b]) => a.localeCompare(b))));
}

test("changes reach hosts linked only through others, and gossip stops", () => {
  const clock = { now: 1000 };
  const [a, b, c] = ["a", "b", "c"].map((name) => new Host(name, clock)) as [Host, Host, Host];
  link(a, b);
  link(b, c);
  for (const host of [a, b, c]) host.scan();

  clock.now = 2000;
  a.local.set(DEMO, gitPlugin("r1"));
  a.local.set(DEMO_SETTINGS, settings({ theme: "dark" }));
  run(a, a.scan());
  assert.equal(view(c), view(a));

  clock.now = 3000;
  c.local.set(DEMO_SETTINGS, settings({ theme: "light" }));
  run(c, c.scan());
  assert.equal(view(a), view(c));
  assert.equal(view(b), view(c));
});

test("concurrent edits settle on the later one everywhere", () => {
  const clock = { now: 1000 };
  const [a, b, c] = ["a", "b", "c"].map((name) => new Host(name, clock)) as [Host, Host, Host];
  link(a, b);
  link(b, c);
  for (const host of [a, b, c]) {
    host.local.set(DEMO, gitPlugin("r1"));
    host.local.set(DEMO_SETTINGS, settings({ theme: "base" }));
  }
  run(a, a.scan());
  for (const host of [b, c]) host.scan();

  clock.now = 2000;
  a.local.set(DEMO_SETTINGS, settings({ theme: "from-a" }));
  const fromA = a.scan();
  clock.now = 2500;
  c.local.set(DEMO_SETTINGS, settings({ theme: "from-c" }));
  const fromC = c.scan();
  run(a, fromA);
  run(c, fromC);

  for (const host of [a, b, c]) {
    assert.deepEqual(host.local.get(DEMO_SETTINGS), settings({ theme: "from-c" }), host.name);
  }
});

test("a host that was offline catches up from a digest", () => {
  const clock = { now: 1000 };
  const a = new Host("a", clock);
  const b = new Host("b", clock);
  a.scan();
  b.scan();
  clock.now = 2000;
  a.local.set(DEMO, gitPlugin("r1"));
  a.scan();
  clock.now = 3000;
  a.local.set(DEMO, gitPlugin("r2"));
  a.scan();

  b.replica.receive(a.replica.newerThan(b.replica.digest()));
  b.applyPending();
  assert.deepEqual(b.scan(), []);
  assert.equal(view(b), view(a));
  assert.deepEqual(a.replica.newerThan(b.replica.digest()), []);
});
