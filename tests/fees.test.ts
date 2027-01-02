import { test } from "node:test";
import assert from "node:assert/strict";
import { fees } from "../lib/fees";

const approx = (actual: number, expected: number) => {
  assert.ok(
    Math.abs(actual - expected) < 0.01,
    `expected ${actual} to be within ₹0.01 of ₹${expected}`,
  );
};

test("charges: a small intraday round trip on ₹10,000 each side is about ₹10.63", () => {
  approx(fees(10_000, 10_000), 10.63);
});

test("charges: brokerage is capped at ₹20 per side for a ₹100,000 round trip", () => {
  approx(fees(100_000, 100_000), 82.68);
});

test("charges: a short sale followed by a lower buy-back charges stamp on the buy side", () => {
  approx(fees(9_900, 10_000), 10.59);
});
