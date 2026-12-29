import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { watchConnection } from "../client/connection-watch";

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("connection watch", () => {
  it("registers the panels once glab or an account appears later, and announces host changes", async () => {
    const answers: string[][] = [[], ["https://gitlab.example.com"], ["https://gitlab.example.com"]];
    const connected: boolean[] = [];
    let announced = 0;
    const watch = watchConnection({
      readHosts: async () => answers.shift() ?? [],
      onConnected: (next) => connected.push(next),
      onHostsChanged: () => announced++,
      intervalMs: 60_000,
    });
    try {
      await settle();
      assert.deepEqual(connected, [false]);
      await watch.refresh();
      assert.deepEqual(connected, [false, true]);
      assert.equal(announced, 1);
      await watch.refresh();
      assert.equal(announced, 1);
    } finally {
      watch.stop();
    }
  });

  it("does not announce a change that the settings screen reported itself", async () => {
    const answers: string[][] = [
      ["https://a.example.com"],
      ["https://a.example.com", "https://b.example.com"],
    ];
    let announced = 0;
    const watch = watchConnection({
      readHosts: async () => answers.shift() ?? [],
      onConnected: () => {},
      onHostsChanged: () => announced++,
    });
    try {
      await settle();
      await watch.refresh({ announce: false });
      assert.equal(announced, 0);
    } finally {
      watch.stop();
    }
  });

  it("hides the panels when the host refuses the account check, and shows them once it is allowed", async () => {
    let denied = true;
    const connected: boolean[] = [];
    const watch = watchConnection({
      readHosts: async () => {
        if (denied) {
          throw Object.assign(new Error("Access denied"), { code: "access_denied" });
        }
        return ["https://gitlab.example.com"];
      },
      onConnected: (next) => connected.push(next),
      onHostsChanged: () => {},
    });
    try {
      await settle();
      assert.deepEqual(connected, [false]);
      denied = false;
      await watch.refresh();
      assert.deepEqual(connected, [false, true]);
      denied = true;
      await watch.refresh();
      assert.deepEqual(connected, [false, true, false]);
    } finally {
      watch.stop();
    }
  });

  it("shows the panels when the account check fails before any answer", async () => {
    const connected: boolean[] = [];
    const watch = watchConnection({
      readHosts: async () => {
        throw new Error("daemon unreachable");
      },
      onConnected: (next) => connected.push(next),
      onHostsChanged: () => {},
    });
    try {
      await settle();
      assert.deepEqual(connected, [true]);
      await watch.refresh();
      assert.deepEqual(connected, [true]);
    } finally {
      watch.stop();
    }
  });
});
