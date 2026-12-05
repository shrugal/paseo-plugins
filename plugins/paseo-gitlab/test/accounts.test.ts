import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

process.env.XDG_STATE_HOME = mkdtempSync(join(tmpdir(), "paseo-gitlab-accounts-"));
const { forgetGlabLogins, glabLogins, listAccounts } = await import("../server/accounts");
const state = await import("../server/state");

const SAVED = "https://gitlab.example.com";
const GLAB = "https://glab.example.com";

describe("account list", () => {
  it("lists only saved accounts while glab logins are off, without asking glab", async () => {
    state.writeHost(SAVED);
    let asked = 0;
    const accounts = await listAccounts(async () => {
      asked++;
      return { hosts: [GLAB], error: null };
    });
    assert.deepEqual(accounts, {
      hosts: [SAVED],
      active: SAVED,
      saved: [SAVED],
      glab: { enabled: false, hosts: [], error: null },
    });
    assert.equal(asked, 0);
  });

  it("adds every host glab is signed in to, once, after the saved ones", async () => {
    forgetGlabLogins();
    state.setUseGlab(true);
    const accounts = await listAccounts(async () => ({ hosts: [SAVED, GLAB], error: null }));
    assert.deepEqual(accounts.hosts, [SAVED, GLAB]);
    assert.deepEqual(accounts.saved, [SAVED]);
    assert.deepEqual(accounts.glab, { enabled: true, hosts: [GLAB], error: null });
    assert.equal(accounts.active, SAVED);
  });

  it("makes the first glab host active when no account is saved", async () => {
    forgetGlabLogins();
    state.withAccount(SAVED, () => state.clearHost());
    const accounts = await listAccounts(async () => ({ hosts: [GLAB], error: null }));
    assert.equal(accounts.active, GLAB);
    assert.deepEqual(accounts.saved, []);
  });

  it("asks glab at most once a minute", async () => {
    forgetGlabLogins();
    let asked = 0;
    const lister = async () => {
      asked++;
      return { hosts: [GLAB], error: null };
    };
    await glabLogins(lister, 1_000);
    await glabLogins(lister, 30_000);
    assert.equal(asked, 1);
    await glabLogins(lister, 62_000);
    assert.equal(asked, 2);
  });
});
