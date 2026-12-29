import assert from "node:assert/strict";
import { test } from "node:test";
import { isInside, startedInside } from "../shared/paths";
import { deletedFolder, runningProjectWarnings } from "./archive";

test("paths: a folder contains itself and what's below it, not its namesakes", () => {
  assert.equal(isInside("/w/app", "/w/app"), true);
  assert.equal(isInside("/w/app/", "/w/app/docker"), true);
  assert.equal(isInside("/w/app", "/w/app-2"), false);
  assert.equal(isInside("/w/app/docker", "/w/app"), false);
  assert.equal(isInside("/", "/w/app"), true);
  assert.equal(isInside("/w/App", "/w/app"), false);
  assert.equal(isInside("C:\\w\\app", "c:/w/App/docker"), true);
});

test("paths: a project is matched by the path Docker recorded and by the real one", () => {
  const linked = { workingDir: "/home/me/app/docker", realDir: "/volume1/homes/me/app/docker" };
  assert.equal(startedInside("/volume1/homes/me/app", linked), true);
  assert.equal(startedInside("/home/me/app", linked), true);
  assert.equal(startedInside("/volume1/homes/me/app-2", linked), false);
  assert.equal(startedInside("/", { workingDir: null, realDir: null }), false);
});

test("archive: only a worktree Paseo made and nobody else has open is deleted", () => {
  const tree = { id: "a", workspaceDirectory: "/trees/x/fix", worktreeSlug: "fix" };
  assert.equal(deletedFolder("a", [tree]), "/trees/x/fix");
  assert.equal(deletedFolder("a", [{ id: "a", workspaceDirectory: "/repo" }]), null);
  assert.equal(deletedFolder("gone", [tree]), null);
  // opened on a package inside the worktree: the whole worktree goes
  const inner = { ...tree, workspaceDirectory: "/trees/x/fix/packages/api" };
  assert.equal(deletedFolder("a", [inner]), "/trees/x/fix");
  assert.equal(deletedFolder("a", [inner, { id: "b", workspaceDirectory: "/trees/x/fix" }]), null);
  assert.equal(deletedFolder("a", [tree, { id: "b", workspaceDirectory: "/trees/x/fix-2" }]), "/trees/x/fix");
});

test("archive: warns once per Compose project running from the folder", () => {
  const same = (dir: string) => dir;
  const containers = [
    { project: "shop", workingDir: "/trees/x/fix" },
    { project: "shop", workingDir: "/trees/x/fix" },
    { project: "mail", workingDir: "/trees/x/fix/docker" },
    { project: "other", workingDir: "/trees/x/fix-2" },
    { project: "", workingDir: "" },
  ];
  const warnings = runningProjectWarnings("/trees/x/fix", containers, same);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0].message, /project shop .* 2 running containers\. They keep/);
  assert.match(warnings[1].message, /project mail .* 1 running container\. It keeps/);
  assert.deepEqual(runningProjectWarnings("/trees/x/none", containers, same), []);
  const linked = (dir: string) => dir.replace(/^\/home\//, "/volume1/homes/");
  assert.equal(
    runningProjectWarnings("/volume1/homes/t", [{ project: "p", workingDir: "/home/t" }], linked).length,
    1,
  );
});
