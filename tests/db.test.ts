import test from "node:test";
import assert from "node:assert/strict";
import { buildUpsert } from "../lib/db.ts";

test("upsert SQL: conflict columns are not updated, other columns are", () => {
  const { sql, vals } = buildUpsert("trades", { mode: "paper", symbol: "ABC", entry_at: "2026-12-28T03:50:00Z", pnl: 5 }, "mode,symbol,entry_at");
  assert.match(sql, /^insert into public\."trades" \("mode","symbol","entry_at","pnl"\) values \(\$1,\$2,\$3,\$4\) on conflict \("mode","symbol","entry_at"\) do update set "pnl"=excluded\."pnl"$/);
  assert.deepEqual(vals, ["paper", "ABC", "2026-12-28T03:50:00Z", 5]);
});
test("upsert SQL: objects and arrays go in as JSON, many rows number their parameters in order", () => {
  const { sql, vals } = buildUpsert("watch_snapshots", [{ at: "a", top: [{ s: "X" }] }, { at: "b", top: null }]);
  assert.match(sql, /values \(\$1,\$2\),\(\$3,\$4\)$/);
  assert.deepEqual(vals, ["a", '[{"s":"X"}]', "b", null]);
});
test("upsert SQL: only conflict columns means do nothing", () => {
  assert.match(buildUpsert("t", { a: 1 }, "a").sql, /on conflict \("a"\) do nothing$/);
});
