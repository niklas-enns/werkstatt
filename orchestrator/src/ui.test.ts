import assert from "node:assert/strict";
import { test } from "node:test";
import { columns, cost, duration, visible } from "./ui.js";

test("the visible length ignores color codes", () => {
  assert.equal(visible("\x1b[32m✔\x1b[39m done"), 6);
});

test("details are right-aligned, or move to the next line when there's no room", () => {
  const line = columns("left", "right");
  assert.ok(line.startsWith("left ") && line.endsWith(" right") && !line.includes("\n"));
  assert.ok(columns("x".repeat(100), "detail").includes("\n"));
  assert.equal(columns("only text"), "only text");
});

test("cost and duration read naturally", () => {
  assert.equal(cost(1.506, 26), "$1.51 · 26 turns");
  assert.equal(cost(3.5), "$3.50");
  assert.equal(duration(42_000), "42s");
  assert.equal(duration(492_000), "8m 12s");
  assert.equal(duration(65_000), "1m 05s");
});
