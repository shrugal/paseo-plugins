import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** What Paseo provides to a plugin's bundles instead of its node_modules. */
const HOST = /^(@getpaseo\/plugin(\/.*)?|react(\/.*)?|react-native|zod|@tanstack\/react-query)$/;

function sources(): string[] {
  const files = ["index.client.tsx", "index.server.ts"];
  for (const folder of ["client", "server", "shared"]) {
    for (const name of readdirSync(path.join(root, folder))) {
      if (/\.tsx?$/.test(name)) files.push(path.join(folder, name));
    }
  }
  return files;
}

// Paseo resolves every import of the plugin's code, type imports included, when it builds the plugin,
// and an install from Git runs `npm ci --omit=dev`, so dev dependencies are not there.
test("imports only packages that an install from Git has", () => {
  const { dependencies = {} } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
  };
  const missing: string[] = [];
  for (const file of sources()) {
    const text = readFileSync(path.join(root, file), "utf8");
    for (const [, specifier] of text.matchAll(/\bfrom\s+"([^"]+)"/g)) {
      if (specifier!.startsWith(".") || specifier!.startsWith("node:") || HOST.test(specifier!)) continue;
      const name = specifier!.startsWith("@")
        ? specifier!.split("/").slice(0, 2).join("/")
        : specifier!.split("/")[0]!;
      if (!(name in dependencies)) missing.push(`${file}: ${specifier}`);
    }
  }
  assert.deepEqual(missing, []);
});
