import { execFile } from "node:child_process";

const GIT_TIMEOUT_MS = 5000;
const FETCH_TIMEOUT_MS = 60_000;
const SWITCH_TIMEOUT_MS = 30_000;

export type GitRunner = (directory: string, args: string[]) => Promise<string | null>;

export const runGit: GitRunner = (directory, args) =>
  new Promise((done) => {
    execFile("git", ["-C", directory, ...args], { timeout: GIT_TIMEOUT_MS }, (error, stdout) => {
      done(error ? null : stdout.trim() || null);
    });
  });

function gitCommand(directory: string, args: string[], timeout: number): Promise<void> {
  return new Promise((done, fail) => {
    execFile(
      "git",
      ["-C", directory, ...args],
      { timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
      (error, _stdout, stderr) => {
        if (error) {
          fail(new Error(stderr.trim().replace(/^(?:fatal|error): /gm, "") || error.message));
        } else {
          done();
        }
      },
    );
  });
}

export async function switchBranch(
  directory: string,
  branch: string,
  git: GitRunner = runGit,
): Promise<void> {
  if (!branch || branch.startsWith("-")) {
    throw new Error(`"${branch}" is not a branch name.`);
  }
  await gitCommand(
    directory,
    ["fetch", "--quiet", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`],
    FETCH_TIMEOUT_MS,
  );
  const local = await git(directory, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
  await gitCommand(
    directory,
    local ? ["switch", "--quiet", branch] : ["switch", "--quiet", "--track", `origin/${branch}`],
    SWITCH_TIMEOUT_MS,
  );
}

export function parseRemote(remote: string): { hostname: string; path: string } | null {
  const scp = remote.match(/^[\w.-]+@([^:/]+):(.+?)(?:\.git)?\/?$/);
  if (scp) {
    return { hostname: scp[1]!.toLowerCase(), path: scp[2]! };
  }
  try {
    const url = new URL(remote);
    const path = url.pathname
      .replace(/^\/+/, "")
      .replace(/\.git\/?$/, "")
      .replace(/\/+$/, "");
    return path ? { hostname: url.hostname.toLowerCase(), path } : null;
  } catch {
    return null;
  }
}

export interface WorkspaceCheckout {
  branch: string;
  projectPath: string;
}

export async function readCheckout(
  directory: string,
  host: string,
  git: GitRunner = runGit,
): Promise<WorkspaceCheckout | null> {
  const [branch, remote] = await Promise.all([
    git(directory, ["rev-parse", "--abbrev-ref", "HEAD"]),
    git(directory, ["remote", "get-url", "origin"]),
  ]);
  if (!branch || branch === "HEAD" || !remote) {
    return null;
  }
  const parsed = parseRemote(remote);
  if (!parsed || parsed.hostname !== new URL(host).hostname.toLowerCase()) {
    return null;
  }
  return { branch, projectPath: parsed.path };
}

export async function originForDirectory(
  directory: string,
  hosts: string[],
  git: GitRunner = runGit,
): Promise<{ host: string; projectPath: string } | null> {
  if (hosts.length === 0) {
    return null;
  }
  const remote = await git(directory, ["remote", "get-url", "origin"]);
  const parsed = remote ? parseRemote(remote) : null;
  const host = hosts.find((candidate) => new URL(candidate).hostname.toLowerCase() === parsed?.hostname);
  return parsed && host ? { host, projectPath: parsed.path } : null;
}

export async function hostForDirectory(
  directory: string,
  hosts: string[],
  git: GitRunner = runGit,
): Promise<string | null> {
  return (await originForDirectory(directory, hosts, git))?.host ?? null;
}
