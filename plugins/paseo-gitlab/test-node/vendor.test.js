import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const vendored = new URL("../server/vendor/paseo-fleet-kit/src/", import.meta.url).pathname;
const upstream = new URL("../../../libs/paseo-fleet-kit/src/", import.meta.url).pathname;

test("the vendored paseo-fleet-kit matches libs/paseo-fleet-kit", { skip: !existsSync(upstream) }, () => {
  const files = readdirSync(upstream).sort();
  assert.deepEqual(readdirSync(vendored).sort(), files);
  for (const file of files) {
    assert.equal(
      readFileSync(join(vendored, file), "utf8"),
      readFileSync(join(upstream, file), "utf8"),
      `${file} differs: copy libs/paseo-fleet-kit/src into server/vendor/paseo-fleet-kit/`,
    );
  }
});
