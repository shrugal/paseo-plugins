import assert from "node:assert/strict";
import { test } from "node:test";
import { mixColors } from "../client/colors";

test("mixing blends each channel by the amount", () => {
  assert.equal(mixColors("#27272a", "#fafafa", 0), "#27272a");
  assert.equal(mixColors("#27272a", "#fafafa", 1), "#fafafa");
  assert.equal(mixColors("#000000", "#ffffff", 0.5), "#808080");
  assert.equal(mixColors("#f4f4f5", "#1a1a1e", 0.08), "#e3e3e4");
});

test("mixing reads three-digit and uppercase hex", () => {
  assert.equal(mixColors("#000", "#FFF", 0.5), "#808080");
});

test("a color that is not hex leaves the base unchanged", () => {
  assert.equal(mixColors("rgb(39, 39, 42)", "#fafafa", 0.08), "rgb(39, 39, 42)");
  assert.equal(mixColors("#27272a", "white", 0.08), "#27272a");
});
