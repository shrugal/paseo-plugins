/** Forward slashes, no trailing one, and one case on Windows, where paths ignore it. */
function normal(path: string): string {
  const slashed = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return /^([A-Za-z]:|\/\/)/.test(slashed) ? slashed.toLowerCase() : slashed;
}

/** Whether `path` is `folder` or lies below it. Compares the names only; links aren't followed. */
export function isInside(folder: string, path: string): boolean {
  const root = normal(folder);
  const target = normal(path);
  return target === root || target.startsWith(`${root}/`);
}

/** Whether a Compose project was started from `folder`, by the path Docker recorded or its real one. */
export function startedInside(
  folder: string,
  { workingDir, realDir }: { workingDir: string | null; realDir: string | null },
): boolean {
  return [workingDir, realDir].some((dir) => dir !== null && isInside(folder, dir));
}
