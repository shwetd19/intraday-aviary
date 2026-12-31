import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MomentumEngine, mcfg, type MCfg } from "../lib/momentum/engine";
import type { Tick } from "../lib/breakout/candles";
import type { UStock } from "../lib/breakout/baseline";
import { ist } from "./fakeBroker";

const cfg: MCfg = { ...mcfg(), capital: 10_000, leverage: 5, maxPositions: 3, dayLoss: 1000, longs: true, shorts: true };
// 20% band stock, previous close 100.
const STOCK = { token: 1, symbol: "RUNNER", prevClose: 100, upperCircuit: 120, lowerCircuit: 80, tick: 0.05 } as unknown as UStock;

function setup(start = "10:00", c: Partial<MCfg> = {}) {
  const dir = mkdtempSync(path.join(process.env.TEST_TMP ?? os.tmpdir(), "momentum-test-"));
  let t = ist(start).getTime();
  const e = new MomentumEngine("test", { now: () => new Date(t), dir: () => dir }, () => ({ ...cfg, ...c }));
  e.setUniverse([STOCK]);
  let vol = 1_000_000; // about Rs 10 Cr traded so far today
  /** One tick per second. `buy` = this second's volume traded at the offer (negative = at the bid). */
  const tick = (last: number, o: { buy?: number; totBuy?: number; totSell?: number; high?: number; low?: number; atp?: number } = {}) => {
    const qty = Math.abs(o.buy ?? 10_000);
    vol += qty;
    const sp = 0.05;
    const tk: Tick = {
      token: 1, last, volume: vol, atp: o.atp ?? 104, totBuy: o.totBuy ?? 300_000, totSell: o.totSell ?? 100_000,
      dayHigh: o.high ?? last, dayLow: o.low ?? 95, prevClose: 100,
      // a buy prints at the offer, a sell at the bid
      bid: (o.buy ?? 1) >= 0 ? last - sp : last, ask: (o.buy ?? 1) >= 0 ? last : last + sp,
    };
    e.onTicks([tk]);
    t += 1000;
  };
  const at = (hhmm: string) => { t = ist(hhmm).getTime(); };
  return { e, tick, at };
}

test("long: a big gainer with bulk buying is bought after 15 seconds of confirmation", () => {
  const { e, tick } = setup();
  for (let i = 0; i < 15; i++) tick(108 + i * 0.01);
  assert.equal(e.state().positions.length, 0, "not before 15 s");
  for (let i = 0; i < 3; i++) tick(108.2 + i * 0.01);
  const p = e.state().positions[0];
  assert.ok(p, "bought");
  assert.equal(p.side, "long");
  assert.equal(p.qty, Math.floor(50_000 / 3 / p.entry), "Rs 10,000 x 5 over 3 positions");
});

test("long: each condition can block the buy on its own", () => {
  const blocked = (o: Parameters<ReturnType<typeof setup>["tick"]>[1], last = 108, start = "10:00") => {
    const { e, tick } = setup(start);
    for (let i = 0; i < 25; i++) tick(last, o);
    return e.state().positions.length === 0;
  };
  assert.ok(blocked({}, 103), "only up 3%");
  assert.ok(blocked({ totBuy: 150_000, totSell: 100_000 }), "book only 1.5x buyers");
  assert.ok(blocked({ buy: -10_000 }), "trades hitting the bid");
  assert.ok(blocked({ high: 112 }), "3.6% below the day high");
  assert.ok(blocked({ atp: 109 }), "below the day's average price");
  assert.ok(blocked({}, 118.5), "too close to the upper circuit");
  assert.ok(blocked({}, 108, "09:20"), "before 09:30");
  assert.ok(blocked({}, 108, "12:00"), "after 12:00");
  assert.ok(!blocked({}), "control: all good -> bought");
});

test("long: sells 2% below the highest price since the buy, not before", () => {
  const { e, tick } = setup();
  for (let i = 0; i < 17; i++) tick(108);
  const p = e.state().positions[0];
  assert.ok(p);
  for (const px of [109, 111, 113, 112, 111.5]) tick(px);
  assert.equal(e.state().positions.length, 1, "1.3% off the 113 high: still held");
  tick(110.7); // 2.04% below 113
  assert.equal(e.state().positions.length, 0);
  const t = e.state().trades[0];
  assert.match(t.reason, /fell .*% from the high 113/);
  assert.ok(t.pnl > 0, `net ${t.pnl}`);
});

test("long: the first stop is 2% below the buy price", () => {
  const { e, tick } = setup();
  for (let i = 0; i < 17; i++) tick(108);
  const entry = e.state().positions[0].entry;
  tick(entry * 0.985);
  assert.equal(e.state().positions.length, 1);
  tick(entry * 0.979);
  assert.equal(e.state().positions.length, 0);
  assert.ok(e.state().trades[0].pnl < 0);
});

test("long: sells just below the upper circuit", () => {
  const { e, tick } = setup();
  for (let i = 0; i < 17; i++) tick(108);
  for (const px of [112, 116, 119.5]) tick(px);
  assert.equal(e.state().positions.length, 0);
  assert.match(e.state().trades[0].reason, /upper circuit/);
});

test("short: a stock down 7%+ with bulk selling is shorted and bought back 2% above its low", () => {
  const { e, tick } = setup();
  const sell = { buy: -10_000, totBuy: 100_000, totSell: 300_000, low: undefined as number | undefined, atp: 95 };
  for (let i = 0; i < 17; i++) tick(92, { ...sell, low: 92 });
  const p = e.state().positions[0];
  assert.ok(p, "shorted");
  assert.equal(p.side, "short");
  for (const px of [91, 89, 90]) tick(px, { ...sell, low: 89 });
  assert.equal(e.state().positions.length, 1, "1.1% above the 89 low: still held");
  tick(90.8, { ...sell, low: 89 }); // 2.02% above 89
  assert.equal(e.state().positions.length, 0);
  const t = e.state().trades[0];
  assert.match(t.reason, /rose .*% from the low 89/);
  assert.ok(t.pnl > 0);
});

test("short: only down 5% is not shorted", () => {
  const { e, tick } = setup();
  for (let i = 0; i < 25; i++) tick(95, { buy: -10_000, totBuy: 100_000, totSell: 300_000, low: 95, atp: 97 });
  assert.equal(e.state().positions.length, 0);
});

test("everything is closed at 15:10", () => {
  const { e, tick, at } = setup();
  for (let i = 0; i < 17; i++) tick(108);
  assert.equal(e.state().positions.length, 1);
  at("15:10");
  e.poll();
  assert.equal(e.state().positions.length, 0);
  assert.match(e.state().trades[0].reason, /square-off/);
});

test("day loss limit stops new trades", () => {
  const { e, tick } = setup("10:00", { dayLoss: 100 });
  for (let i = 0; i < 17; i++) tick(108);
  tick(105); // stop-out: ~-2.8% on ~Rs 16.6k = ~-Rs 480
  assert.equal(e.state().trades.length, 1);
  assert.ok(e.state().stopped, "day stopped");
  for (let i = 0; i < 30; i++) tick(108);
  assert.equal(e.state().positions.length, 0, "no new trade after the loss limit");
});

test("the engine has no way to place an order", () => {
  const { e } = setup();
  const proto = Object.getOwnPropertyNames(Object.getPrototypeOf(e));
  for (const k of ["place", "cancel", "modify"]) assert.ok(!proto.includes(k));
});

test("fast variant: a loser is cut 0.5% below the buy price, a winner still rides the 2% trail", () => {
  const { e, tick } = setup("10:00", { stopPct: 0.5 });
  for (let i = 0; i < 17; i++) tick(108);
  const entry = e.state().positions[0].entry;
  tick(entry * 0.996);
  assert.equal(e.state().positions.length, 1, "-0.4%: held");
  tick(entry * 0.994);
  assert.equal(e.state().positions.length, 0);
  assert.match(e.state().trades[0].reason, /first stop/);

  const w = setup("10:00", { stopPct: 0.5 });
  for (let i = 0; i < 17; i++) w.tick(108);
  for (const px of [110, 113, 111.5]) w.tick(px);
  assert.equal(w.e.state().positions.length, 1, "1.3% off the high: held (the 0.5% stop does not trail)");
  w.tick(110.7);
  assert.match(w.e.state().trades[0].reason, /from the high 113/);
});

test("momentum stock list: keeps F&O-style and 10/20% stocks, drops 2%/5% bands, odd series and junk limits", async () => {
  const { momentumList } = await import("../lib/momentum/universe");
  const q = (close: number, up: number, down: number) => ({ ohlc: { close }, upper_circuit_limit: up, lower_circuit_limit: down });
  const quotes: Record<string, ReturnType<typeof q>> = {
    "NSE:SWIGGY": q(200, 230, 170), // 15%: not a listed band (F&O), kept
    "NSE:HIKAL": q(230, 253, 207), // 10%
    "NSE:TINY5": q(100, 105, 95), // 5% band: dropped
    "NSE:PENNY": q(10, 11, 9), // under Rs 20
    "NSE:JUNK": q(100, 90, 80), // limits make no sense
    "NSE:XYZ-BE": q(100, 110, 90),
  };
  const list = await momentumList("t", {
    instruments: async () => Object.keys(quotes).map((k, i) => ({ token: i + 1, symbol: k.slice(4) })),
    quotes: async () => quotes,
  }, { minPrice: 20, maxPrice: 5000 });
  assert.deepEqual(list.map((s) => s.symbol).sort(), ["HIKAL", "SWIGGY"]);
});

test("a stock that has traded less than Rs 2 Cr today is not bought", () => {
  const { e, tick } = setup("10:00", { minDayValue: 1e12 });
  for (let i = 0; i < 25; i++) tick(108);
  assert.equal(e.state().positions.length, 0);
});

test("user rules: Rs 20 loss limit per trade, 15-minute no-progress exit, tighter trail once 3% up", () => {
  const user = { longMinChg: 4, maxPositions: 6, maxLossRs: 20, timeStopMin: 15, timeStopGainPct: 1, tightAfterPct: 3, tightTrailPct: 1 };
  // loss limit
  const a = setup("10:00", user);
  for (let i = 0; i < 17; i++) a.tick(108);
  const p = a.e.state().positions[0];
  assert.equal(p.qty, Math.floor(50_000 / 6 / p.entry), "Rs 50,000 over 6 trades");
  a.tick(p.entry - 15 / p.qty); // about Rs 15 down at the bid (bid = last - 0.05)
  assert.equal(a.e.state().positions.length, 1);
  a.tick(p.entry - 25 / p.qty);
  assert.equal(a.e.state().positions.length, 0);
  assert.match(a.e.state().trades[0].reason, /loss limit/);
  // no progress after 15 minutes
  const b = setup("10:00", user);
  for (let i = 0; i < 17; i++) b.tick(108);
  const e0 = b.e.state().positions[0].entry;
  b.at("10:10"); b.tick(e0 * 1.005);
  assert.equal(b.e.state().positions.length, 1, "10 min, +0.5%: held");
  b.at("10:16"); b.tick(e0 * 1.005);
  assert.equal(b.e.state().positions.length, 0);
  assert.match(b.e.state().trades[0].reason, /no real progress/);
  // a winner: +1% after 15 min is kept; once 3% up the trail is 1%
  const c = setup("10:00", user);
  for (let i = 0; i < 17; i++) c.tick(108);
  const e1 = c.e.state().positions[0].entry;
  c.at("10:20"); c.tick(e1 * 1.04);
  assert.equal(c.e.state().positions.length, 1);
  c.tick(e1 * 1.04 * 0.992);
  assert.equal(c.e.state().positions.length, 1, "0.8% off the high: held");
  c.tick(e1 * 1.04 * 0.989);
  assert.equal(c.e.state().positions.length, 0);
  assert.match(c.e.state().trades[0].reason, /from the high/);
  assert.ok(c.e.state().trades[0].pnl > 0);
});

test("catch the jump: buys while the price jumps 3% within a minute on heavy volume, not a stock that is merely up", () => {
  const jump = { burstPct: 3, burstVolX: 3 };
  {
    const { e, tick } = setup("10:00", jump);
    for (let i = 0; i < 40; i++) tick(108, { high: 110 }); // up 8% but flat for 40 s, 1.8% below the day high
    assert.equal(e.state().positions.length, 0, "no jump: no buy");
  }
  {
    const { e, tick } = setup("10:00", jump);
    for (let i = 0; i < 20; i++) tick(105 + i * 0.2, { high: 110 }); // 105 -> 108.8 in 20 s, still below the day high 110
    for (let i = 0; i < 16; i++) tick(108.8, { high: 110 });
    assert.equal(e.state().positions.length, 1, "bought during the jump (the day-high rule does not apply)");
    assert.match(e.state().positions[0].why, /jumped 3\.\d+% in the last minute/);
  }
  {
    const { e, tick } = setup("10:00", jump);
    for (let i = 0; i < 20; i++) tick(105 + i * 0.2, { buy: 100, high: 110 }); // same jump on tiny volume
    for (let i = 0; i < 16; i++) tick(108.8, { buy: 100, high: 110 });
    assert.equal(e.state().positions.length, 0, "a jump on thin volume is not bought");
  }
});

// ---------- gap fade, Heron, intraday permission ----------
import { VARIANTS } from "../lib/momentum/variants";
const variant = (n: string) => VARIANTS.find((v) => v.name === n)!.cfg();
function market(name: string, start: string, stocks: { token: number; symbol: string }[]) {
  const dir = mkdtempSync(path.join(process.env.TEST_TMP ?? os.tmpdir(), "momentum-test-"));
  let t = ist(start).getTime();
  const e = new MomentumEngine(name, { now: () => new Date(t), dir: () => dir }, () => variant(name));
  e.setUniverse(stocks.map((s) => ({ ...s, prevClose: 100, upperCircuit: 120, lowerCircuit: 80 })));
  const T = (token: number, last: number, o: Partial<Tick> = {}): Tick => ({ token, last, volume: 200_000, atp: last, totBuy: 300_000, totSell: 100_000, dayOpen: 104, dayHigh: 106, dayLow: 95, prevClose: 100, bid: last - 0.05, ask: last + 0.05, ...o });
  return { e, T, send: (ticks: Tick[], sec = 1) => { e.onTicks(ticks); t += sec * 1000; } };
}
const FIVE = ["A", "B", "C", "D", "E", "F", "G"].map((symbol, i) => ({ symbol, token: i + 1 }));

test("gap fade: at 09:20 shorts only stocks that opened 3%+ up and are falling, the most traded first, at the bid, once a day", () => {
  const { e, T, send } = market("owl", "09:19", FIVE);
  const all = [T(1, 103), T(2, 103, { volume: 900_000 }), T(3, 105), T(4, 101, { dayOpen: 102 }), T(5, 103, { volume: 10_000 }), T(6, 103)];
  send(all, 59); assert.equal(e.state().positions.length, 0, "not before 09:20");
  send(all, 2); send(all);
  assert.deepEqual(e.state().positions.map((p) => p.symbol), ["B", "A", "F"], "C is above its open, D opened only 2% up, E has too little trading");
  const p = e.state().positions[0];
  assert.deepEqual([p.side, p.entry, p.stop], ["short", 102.95, 105.01], "sold at the bid, stop 2% above");
  send([T(1, 105.2), T(2, 98)]); // A hits the stop, B runs our way
  assert.deepEqual(e.state().trades.map((x) => x.symbol), ["A"]);
  send([T(7, 103)]); send([T(1, 103)]);
  assert.deepEqual(e.state().positions.map((x) => x.symbol), ["B", "F"], "no second look at the market that day");
  send([T(2, 100.1)]); // 2.1% above the low 98
  assert.ok(e.state().trades.find((x) => x.symbol === "B")!.pnl > 0);
});

test("gap fade: logged in too late means no trades; stocks without intraday are skipped and low leverage means a smaller trade", () => {
  const late = market("owl", "10:56", FIVE);
  for (let i = 0; i < 15; i++) late.send([late.T(1, 103)]);
  assert.equal(late.e.state().positions.length, 0); assert.equal(late.e.state().gapDone, true);
  const m = market("owl", "09:19", FIVE); m.e.setMis({ A: 1, B: 2.5, F: 5 });
  const all = [m.T(1, 103), m.T(2, 103), m.T(6, 103)];
  m.send(all, 60); m.send(all);
  const pos = m.e.state().positions;
  assert.deepEqual(pos.map((p) => p.symbol), ["B", "F"]);
  assert.deepEqual(pos.map((p) => Math.round(p.alloc / 1000)), [5, 10], "Rs 2,000 cash each at 2.5x and 5x");
});

test("Heron: buys a big gainer only when it moves up again within 5 minutes; shorts the mirror image", () => {
  const run = (px: (i: number) => number, o: Partial<Tick>, side: 1 | -1) => {
    const { e, T, send } = market("heron", "10:00", FIVE); let vol = 1_000_000;
    for (let i = 0; i < 330; i++) { vol += 5_000; const p = px(i); send([T(1, p, { volume: vol, dayHigh: 109, dayLow: 92, bid: side > 0 ? p - 0.05 : p, ask: side > 0 ? p : p + 0.05, ...o })]); }
    return e.state().positions;
  };
  assert.equal(run(() => 108.5, { atp: 104 }, 1).length, 0, "up 8.5% but flat");
  const L = run((i) => 107 + i * 0.006, { atp: 104 }, 1);
  assert.equal(L[0]?.side, "long"); assert.match(L[0].why, /another 1\.\d+% in 5 minutes/);
  const S = run((i) => 94 - i * 0.006, { atp: 97, totBuy: 100_000, totSell: 300_000 }, -1);
  assert.equal(S[0]?.side, "short");
});

test("Magpie: buys a rising gainer even when sellers fill the order book; the other bot logs why it passed", () => {
  const run = (name: string) => {
    const { e, T, send } = market(name, "10:00", FIVE); let vol = 1_000_000;
    for (let i = 0; i < 330; i++) { vol += 5_000; const p = 107 + i * 0.006; send([T(1, p, { volume: vol, dayHigh: 109, atp: 104, totBuy: 100_000, totSell: 300_000, bid: p - 0.05, ask: p })]); }
    return e;
  };
  assert.equal(run("magpie").state().positions[0]?.symbol, "A");
  const e = run("heron");
  assert.equal(e.state().positions.length, 0, "book 0.33x buyers");
  const dir = (e as unknown as { d: { dir: () => string } }).d.dir();
  const miss = readFileSync(path.join(dir, `signals-${e.state().date}.jsonl`), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.kind === "miss" && r.side === "long");
  assert.ok(miss.length >= 1 && miss.length <= 2, "at most once per 5 minutes");
  assert.ok(miss.some((m) => m.failed.some((f: string) => /book/.test(f))));
});

test("a daily trade cap stops new entries after N trades", () => {
  const { e, tick } = setup("10:00", { maxTradesPerDay: 1, cooldownMin: 0, maxEntriesPerStock: 5 });
  for (let i = 0; i < 17; i++) tick(108);
  assert.equal(e.state().positions.length, 1);
  tick(100); // stopped out
  assert.equal(e.state().positions.length, 0);
  for (let i = 0; i < 30; i++) tick(108);
  assert.equal(e.state().positions.length, 0, "the cap of 1 trade is used up");
});

test("profit lock: after a good day's peak, falling back to half of it closes everything and stops new trades", () => {
  const lock = { trailPct: 50, stopPct: 50, profitLockPct: 3, profitKeepPct: 50, cooldownMin: 0, maxEntriesPerStock: 5 };
  const { e, tick } = setup("10:00", lock);
  for (let i = 0; i < 17; i++) tick(108);
  assert.equal(e.state().positions.length, 1);
  for (let i = 0; i < 5; i++) { tick(112); e.poll(); } // about +3.5% on ~Rs 16.6k: well past 3% of the Rs 10,000 budget
  assert.ok((e.state().dayPeak ?? 0) >= 300, "peak recorded");
  assert.equal(e.state().stopped, undefined, "still going while it holds its gains");
  for (let i = 0; i < 5; i++) { tick(109); e.poll(); } // gave back most of it
  assert.match(e.state().stopped ?? "", /profit lock/);
  assert.equal(e.state().positions.length, 0, "everything closed");
  assert.ok(e.state().trades[0].pnl > 0, "closed in profit, not at a loss");
  for (let i = 0; i < 30; i++) { tick(112); e.poll(); }
  assert.equal(e.state().positions.length, 0, "no new trade after the lock");
});

test("profit lock: a small gain, or the lock switched off, never locks", () => {
  const small = setup("10:00", { trailPct: 50, stopPct: 50, profitLockPct: 3, profitKeepPct: 50 });
  for (let i = 0; i < 17; i++) small.tick(108);
  for (let i = 0; i < 5; i++) { small.tick(108.5); small.e.poll(); } // far below 3% of the budget
  for (let i = 0; i < 5; i++) { small.tick(107.5); small.e.poll(); }
  assert.equal(small.e.state().stopped, undefined);
  const off = setup("10:00", { trailPct: 50, stopPct: 50, profitLockPct: 0 });
  for (let i = 0; i < 17; i++) off.tick(108);
  for (let i = 0; i < 5; i++) { off.tick(112); off.e.poll(); }
  for (let i = 0; i < 5; i++) { off.tick(109); off.e.poll(); }
  assert.equal(off.e.state().stopped, undefined);
  assert.equal(off.e.state().positions.length, 1);
});
