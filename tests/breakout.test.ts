import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { bcfg, entryCheck, planTrade, exitCheck, dayStop, bandOf, type Candle, type EntryCtx } from "../lib/breakout/rules";
import { CandleBook, parseTicks, type Tick, type Closed } from "../lib/breakout/candles";
import { summarize, type UStock } from "../lib/breakout/baseline";
import { BreakoutEngine, type BDeps, type BState } from "../lib/breakout/engine";
import { makeEnv, ist } from "./fakeBroker";

const cfg = { ...bcfg(), capital: 3000, shorts: true, beCoverCharges: false, onePerStock: true, liveDayLimits: true, paperDayLimits: true, swap: false };
const C = (slot: string, o: number, h: number, l: number, c: number, v: number, x: Partial<Candle> = {}): Candle => ({ t: ist(slot).getTime(), slot, o, h, l, c, v, ...x });
const read = (f: string) => readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l));

// ---------- rules: long (section 3), using the DHANBANK example ----------
const dhan = C("13:05", 38.95, 39.14, 38.72, 39.12, 173_000, { bv: 120_000, sv: 40_000, bigB: 1, bigS: 0, bigN: 0 });
const longCtx = (over: Partial<EntryCtx> = {}): EntryCtx => ({
  candle: dhan, closeMinutes: 13 * 60 + 10, dayHighBefore: 39.05, dayLowBefore: 37.9, vwap: 38.6,
  prevClose: 38.24, upperCircuit: 45.88, lowerCircuit: 30.6, normalVol: 20_000,
  account: { tradedToday: false, open: 0, dayStopped: null }, ...over,
});

test("long: the 13:10 DHANBANK candle is a buy", () => {
  const r = entryCheck(longCtx(), "long", cfg);
  assert.ok(r.ok, r.reason);
});

test("long: each rule can block a trade on its own (3.1-3.9)", () => {
  const no = (over: Partial<EntryCtx>, re: RegExp) => { const r = entryCheck(longCtx(over), "long", cfg); assert.equal(r.ok, false, re.source); assert.match(r.reason, re); };
  no({ closeMinutes: 9 * 60 + 25 }, /time/);
  no({ closeMinutes: 14 * 60 + 35 }, /time/);
  no({ normalVol: 40_000 }, /volume/); // 4.3x
  no({ dayHighBefore: 39.2 }, /day high/);
  no({ candle: { ...dhan, o: 39.2, h: 39.3 } }, /green/); // red
  no({ candle: { ...dhan, h: 39.6 } }, /green/); // close in the middle of the range
  no({ vwap: 39.2 }, /VWAP/);
  no({ candle: { ...dhan, bv: 59_000, sv: 40_000 } }, /buy vol/); // 1.48x, needs > 1.5x
  no({ prevClose: 36.4 }, /up <= 7%/);
  no({ upperCircuit: 40.5 }, /upper circuit/);
  no({ account: { tradedToday: true, open: 0, dayStopped: null } }, /no trade in this stock/);
  no({ account: { tradedToday: false, open: 3, dayStopped: null } }, /open/);
  no({ account: { tradedToday: false, open: 0, dayStopped: "3 losing trades" } }, /daily/);
  no({ candle: { ...dhan, partial: true } }, /complete candle/);
  const { bv: _b, sv: _s, ...noFlow } = dhan;
  assert.ok(entryCheck(longCtx({ candle: noFlow }), "long", cfg).ok, "9.1: without tick data (backtest) rule 3.6 is skipped");
});

// ---------- rules: short (section 4) ----------
const red = C("11:00", 100.5, 100.6, 98.9, 99, 200_000, { bv: 30_000, sv: 120_000, bigB: 0, bigS: 2, bigN: 0 });
const shortCtx = (over: Partial<EntryCtx> = {}): EntryCtx => ({
  candle: red, closeMinutes: 11 * 60 + 5, dayHighBefore: 103, dayLowBefore: 99.5, vwap: 100.5,
  prevClose: 102, upperCircuit: 122.4, lowerCircuit: 81.6, normalVol: 30_000,
  account: { tradedToday: false, open: 0, dayStopped: null }, ...over,
});

test("short: mirror rules (4.1-4.8)", () => {
  assert.ok(entryCheck(shortCtx(), "short", cfg).ok, entryCheck(shortCtx(), "short", cfg).reason);
  const no = (over: Partial<EntryCtx>, re: RegExp) => { const r = entryCheck(shortCtx(over), "short", cfg); assert.equal(r.ok, false, re.source); assert.match(r.reason, re); };
  no({ dayLowBefore: 98.8 }, /day low/);
  no({ candle: { ...red, c: 100 }, dayLowBefore: 100.5 }, /red/); // close not in the bottom 30%
  no({ vwap: 98.5 }, /below VWAP/);
  no({ candle: { ...red, sv: 44_000, bv: 30_000 } }, /sell vol/);
  no({ prevClose: 107 }, /down <= 7%/); // -7.5%
  no({ lowerCircuit: 95 }, /lower circuit/); // 4% room
});

test("stop, R and size (5.1-5.4): long DHANBANK (buy ~39.20, stop 38.71, R 0.49) and the short mirror", () => {
  const p = planTrade(39.16, dhan, 0.01, "long", cfg);
  assert.ok(p.ok); if (!p.ok) return;
  assert.deepEqual([p.limit, p.stop, p.R, p.qty], [39.2, 38.71, 0.49, 30]);
  const s = planTrade(99, red, 0.05, "short", cfg);
  assert.ok(s.ok); if (!s.ok) return;
  assert.deepEqual([s.limit, s.stop, s.R, s.qty], [98.9, 100.65, 1.75, 8]); // limit 99 - 0.1% (down to the tick), stop = high + 1 tick
  assert.equal(planTrade(100, { h: 101, l: 97.5 }, 0.05, "long", cfg).ok, false, "stop more than 2% away is skipped");
});

test("exits (6.2-6.6): the DHANBANK path, short mirror, failed breakout, opposite pressure", () => {
  const s = { side: "long" as const, entry: 39.2, R: 0.49, best: 40.47, hit1R: false, halfDone: false };
  assert.deepEqual(exitCheck(s, C("13:10", 39.2, 40.47, 39.1, 40.3, 9), [], 38.9, cfg).map((x) => x.kind), ["stopToEntry", "sellHalf"]);
  const prev = [C("13:55", 43.3, 43.6, 43.05, 43.4, 1), C("14:00", 43.4, 43.7, 43.2, 43.5, 1), C("14:05", 43.5, 43.6, 43.3, 43.4, 1)];
  assert.match(JSON.stringify(exitCheck({ ...s, best: 44, hit1R: true, halfDone: true }, C("14:10", 43.3, 43.3, 42.8, 42.84, 1), prev, 41, cfg)), /trailing/);
  assert.match(JSON.stringify(exitCheck({ ...s, best: 39.4 }, C("13:10", 39.3, 39.4, 38.9, 38.95, 1), [], 39.0, cfg)), /failed breakout/);
  const after1R = exitCheck({ ...s, best: 39.75, hit1R: true }, C("13:10", 39.3, 39.75, 38.9, 38.95, 1), prev, 39.0, cfg);
  assert.equal(after1R.length, 0, "after 1R a close below VWAP is not a failed breakout; trailing only applies to the second half");
  const opp = exitCheck({ ...s, best: 39.75, hit1R: true }, C("13:10", 39.5, 39.75, 39.3, 39.4, 1, { bigS: 1 }), prev, 39.0, cfg);
  assert.match(JSON.stringify(opp), /opposite pressure/);
  assert.equal(exitCheck({ ...s, best: 39.75, hit1R: true }, C("13:10", 39.3, 39.75, 39.3, 39.6, 1, { bigS: 1 }), prev, 39.0, cfg).length, 0, "big sell but a green candle: no exit");
  // Short: 1R / 2R downwards, trailing above the 3-candle HIGH, failed breakout above VWAP.
  const sh = { side: "short" as const, entry: 98.9, R: 2.35, best: 94.1, hit1R: false, halfDone: false };
  assert.deepEqual(exitCheck(sh, C("11:10", 98, 98.2, 94.1, 94.5, 9), [], 99, cfg).map((x) => x.kind), ["stopToEntry", "sellHalf"]);
  const sprev = [C("11:15", 94, 94.4, 93, 93.5, 1), C("11:20", 93.5, 94.2, 92.8, 93, 1), C("11:25", 93, 93.6, 92.5, 92.8, 1)];
  assert.match(JSON.stringify(exitCheck({ ...sh, best: 92.5, hit1R: true, halfDone: true }, C("11:30", 93, 94.8, 92.9, 94.6, 1), sprev, 96, cfg)), /trailing/);
  assert.match(JSON.stringify(exitCheck({ ...sh, best: 98.5 }, C("11:10", 98.6, 99.4, 98.5, 99.3, 1), [], 99, cfg)), /failed breakout/);
  assert.match(JSON.stringify(exitCheck({ ...sh, best: 96, hit1R: true }, C("11:10", 96.2, 96.9, 96, 96.6, 1, { bigB: 1 }), [], 99, cfg)), /opposite pressure/);
});

test("daily limits (7.3-7.5) use realised loss; circuit bands", () => {
  assert.equal(dayStop(-44, 2, cfg), null);
  assert.match(dayStop(-45, 0, cfg)!, /realised loss/);
  assert.match(dayStop(10, 3, cfg)!, /3 losing/);
  assert.deepEqual([bandOf(110, 100), bandOf(120, 100), bandOf(105, 100)], [10, 20, 5]);
});

test("baseline: normal volume per 5-minute slot over the last 20 days, missing slots count as zero", () => {
  const rows: (string | number)[][] = [];
  for (let d = 1; d <= 22; d++) {
    const day = `2026-10-${String(d).padStart(2, "0")}`;
    rows.push([`${day}T09:15:00+0530`, 10, 11, 9, 10, 1000]);
    if (d % 2 === 0) rows.push([`${day}T12:30:00+0530`, 10, 11, 9, 10, 200]);
  }
  rows.push(["2026-10-23T09:15:00+0530", 10, 11, 9, 10, 999_999]);
  const s = summarize(rows, 20, "2026-10-23")!;
  assert.deepEqual([s.days, s.slots["09:15"], s.slots["12:30"], s.avgValue], [20, 1000, 100, 11_000]);
});

// ---------- candles + ticks (section 2) ----------
const tk = (last: number, volume: number, o: Partial<Tick> = {}): Tick => ({ token: 101, last, volume, atp: 38.6, totBuy: 60_000, totSell: 40_000, dayHigh: 39.05, dayLow: 37.9, prevClose: 38.24, bid: last - 0.01, ask: last, ...o });

test("candles: OHLC, volume, BUY/SELL volume by tick side, day high/low before the candle, partial first candle", () => {
  const b = new CandleBook(20, 30);
  b.onTick(tk(38.9, 100_000), ist("13:01").getTime());
  b.onTick(tk(39.0, 110_000), ist("13:04").getTime());
  b.onTick(tk(38.95, 120_000, { ask: 38.95 }), ist("13:05").getTime() + 1000); // 10k at the offer: BUY
  assert.equal(b.closeDue(ist("13:05").getTime() + 2000)[0].candle.partial, true);
  b.onTick(tk(39.14, 200_000, { dayHigh: 39.14, ask: 39.14 }), ist("13:07").getTime()); // 80k BUY
  b.onTick(tk(38.72, 250_000, { bid: 38.72, ask: 38.75 }), ist("13:08").getTime()); // 50k SELL
  b.onTick(tk(39.12, 293_000, { bid: 39.1, ask: 39.13 }), ist("13:09").getTime()); // 43k NEUTRAL
  assert.equal(b.closeDue(ist("13:10").getTime() + 500).length, 0, "waits for the grace period");
  const o = b.closeDue(ist("13:10").getTime() + 2000)[0];
  const c = o.candle;
  assert.deepEqual([c.o, c.h, c.l, c.c, c.v, c.slot, !!c.partial], [38.95, 39.14, 38.72, 39.12, 293_000 - 110_000, "13:05", false]);
  assert.deepEqual([c.bv, c.sv], [90_000, 50_000]);
  assert.equal(o.dayHighBefore, 39.05, "day high before the candle, not its own 39.14");
  assert.equal(o.dayLowBefore, 37.9);
  const flat = b.closeDue(ist("13:15").getTime() + 2000)[0].candle;
  assert.deepEqual([flat.v, flat.c], [0, 39.12], "no ticks: a flat candle keeps the 3-candle lookback in real time");
});

test("big trades (1.4, 2.2): only after 30 minutes of ticks, at >= 20x the average trade size, with their side", () => {
  const b = new CandleBook(20, 30);
  let v = 0;
  const t0 = ist("09:15").getTime();
  for (let i = 0; i <= 31 * 6; i++) { v += 100; b.onTick(tk(100, v, { bid: 99.95, ask: 100.05 }), t0 + i * 10_000); } // 100-share neutral trades
  assert.equal(b.avgTradeSize(101, t0 + 31 * 60_000), 100);
  v += 1999; assert.equal(b.onTick(tk(100.05, v, { bid: 100, ask: 100.05 }), t0 + 31 * 60_000 + 1000), null, "19.99x: not big");
  v += 3000; const big = b.onTick(tk(99.95, v, { bid: 99.95, ask: 100 }), t0 + 31 * 60_000 + 2000);
  assert.deepEqual([big?.qty, big?.side], [3000, "SELL"]);
  const early = new CandleBook(20, 30);
  early.onTick(tk(100, 1000), t0); assert.equal(early.onTick(tk(100.05, 1_000_000), t0 + 5000), null, "no average yet: nothing is called big");
});

test("ticker: parses a full-mode binary packet", () => {
  const buf = new ArrayBuffer(2 + 2 + 184);
  const dv = new DataView(buf);
  dv.setInt16(0, 1); dv.setInt16(2, 184);
  const put = (at: number, x: number) => dv.setUint32(4 + at, x);
  put(0, 101); put(4, 3912); put(12, 3860); put(16, 293000); put(20, 60000); put(24, 40000); put(32, 3914); put(36, 3790); put(40, 3824);
  put(64, 500); put(68, 3911); put(64 + 60, 700); put(64 + 64, 3912);
  const [t] = parseTicks(buf);
  assert.deepEqual([t.token, t.last, t.atp, t.volume, t.totBuy, t.totSell, t.dayHigh, t.dayLow, t.prevClose, t.bid, t.ask], [101, 39.12, 38.6, 293000, 60000, 40000, 39.14, 37.9, 38.24, 39.11, 39.12]);
  assert.equal(parseTicks(new ArrayBuffer(1)).length, 0, "heartbeat");
});

// ---------- engine ----------
const DHAN: UStock = { symbol: "DHAN", token: 101, tick: 0.01, avgValue: 5e7, slots: { "13:05": 20_000, "13:10": 20_000, "11:00": 30_000 }, yHigh: 39, lastClose: 38.24, days: 20, prevClose: 38.24, upperCircuit: 45.88, lowerCircuit: 30.6 };
const SHRT: UStock = { ...DHAN, symbol: "SHRT", token: 102, tick: 0.05, prevClose: 102, upperCircuit: 122.4, lowerCircuit: 81.6 };
const cl = (token: number, candle: Candle, prev: Candle[] = [], dayHighBefore = 39.05, dayLowBefore = 37.9): Closed => ({ token, candle, prev, dayHighBefore, dayLowBefore, big: [] });
const breakout = cl(101, dhan);
const prev3 = [C("13:55", 43.3, 43.6, 43.05, 43.4, 1), C("14:00", 43.4, 43.7, 43.2, 43.5, 1), C("14:05", 43.5, 43.6, 43.3, 43.4, 1)];

function setup(mode: "paper" | "live", liveAllowed = true, start = "13:10", over: Partial<typeof cfg> = {}) {
  const env = makeEnv(start);
  env.clock.advance(2);
  env.control({ mode });
  const d: BDeps = {
    token: () => "t", now: env.clock.now, dir: () => env.dir,
    place: env.broker.place, cancel: env.broker.cancel, modify: env.broker.modify, orders: async () => env.broker.orders,
    brokerPositions: async () => env.broker.positions,
    orderMargin: async (_t, o) => ({ total: (o.qty * o.price) / 5, leverage: 5 }),
    liveAllowed: () => liveAllowed,
  };
  const e = new BreakoutEngine(d, () => ({ ...cfg, ...over }));
  e.setUniverse([DHAN, SHRT]);
  const st = (): BState => JSON.parse(readFileSync(path.join(env.dir, "trader-2026-11-12.json"), "utf8"));
  return { env, e, d, st, journal: () => read(path.join(env.dir, "signals-2026-11-12.jsonl")) };
}

test("engine (paper, long): buy, stop to entry at 1R, half at 2R, rest on the trailing exit; journal has the signal and the exit in Rs and R", async () => {
  const { env, e, st, journal } = setup("paper");
  e.onTicks([tk(39.16, 300_000)]);
  await e.onCandles([breakout]);
  let p = st().positions[0];
  assert.deepEqual([p.state, p.qty, p.entry, p.stop, p.side], ["open", 30, 39.16, 38.71, undefined]);
  env.clock.set("13:15"); env.clock.advance(2);
  e.onTicks([tk(40.47, 400_000)]); e.onTicks([tk(40.3, 410_000)]);
  await e.onCandles([cl(101, C("13:10", 39.2, 40.47, 39.1, 40.3, 90_000), [dhan], 39.14)]);
  p = st().positions[0];
  assert.deepEqual([p.stop, p.qty], [39.16, 15]);
  env.clock.set("14:10"); env.clock.advance(2);
  e.onTicks([tk(42.84, 900_000)]);
  await e.onCandles([cl(101, C("14:05", 43.3, 43.3, 42.8, 42.84, 1000), prev3, 44)]);
  const s = st();
  assert.equal(s.positions.length, 0);
  assert.equal(s.trades[0].qty, 30);
  assert.ok(s.trades[0].pnl > 70);
  const j = journal();
  assert.equal(j.find((x) => x.kind === "signal").taken, true);
  assert.equal(j.find((x) => x.kind === "signal").highConviction, true, "big BUY in the signal candle");
  const ex = j.find((x) => x.kind === "exit");
  assert.ok(ex.rMult > 4 && ex.net > 70, JSON.stringify(ex));
  assert.equal(env.broker.calls.place + env.broker.calls.modify + env.broker.calls.cancel, 0, "paper never touches the broker");
});

test("engine (paper, short): sells the breakdown, covers half at 2R and the rest above the 3-candle high", async () => {
  const { env, e, st } = setup("paper", true, "11:05");
  const t = (last: number) => tk(last, 500_000, { token: 102, atp: 100.5, prevClose: 102, bid: last, ask: last + 0.05 });
  e.onTicks([t(99)]);
  await e.onCandles([cl(102, red, [], 103, 99.5)]);
  let p = st().positions[0];
  assert.deepEqual([p.side, p.state, p.entry, p.stop, p.qty], ["short", "open", 99, 100.65, 8]); // sold at the bid 99 (>= limit 98.9)
  env.clock.set("11:10"); env.clock.advance(2);
  e.onTicks([t(94.4)]); e.onTicks([t(94.6)]);
  await e.onCandles([cl(102, C("11:05", 98.5, 98.6, 94.4, 94.6, 50_000), [red], 101.2, 98.9)]);
  p = st().positions[0];
  assert.deepEqual([p.stop, p.qty], [99, 4], "stop down to the entry, half covered");
  env.clock.set("11:30"); env.clock.advance(2);
  e.onTicks([t(94.6)]);
  const sprev = [C("11:15", 94, 94.4, 93, 93.5, 1), C("11:20", 93.5, 94.2, 92.8, 93, 1), C("11:25", 93, 93.6, 92.5, 92.8, 1)];
  await e.onCandles([cl(102, C("11:25", 93, 94.8, 92.9, 94.6, 1), sprev, 101.2, 92.5)]);
  const s = st();
  assert.equal(s.positions.length, 0);
  assert.ok(s.trades[0].pnl > 0, `net ${s.trades[0].pnl}`);
  assert.match(s.trades[0].whySell!, /trailing/);
});

test("engine (paper): a stop-out is a losing trade; after 3 no new trades (7.4)", async () => {
  const { e, st } = setup("paper");
  const syms = [0, 1, 2].map((j) => ({ ...DHAN, symbol: `S${j}`, token: 200 + j }));
  e.setUniverse([DHAN, ...syms]);
  for (let i = 0; i < 3; i++) {
    const tok = 200 + i;
    e.onTicks([tk(39.16, 300_000, { token: tok })]);
    await e.onCandles([{ ...breakout, token: tok }]);
    e.onTicks([tk(38.71, 310_000, { token: tok })]); // at the stop: ~Rs 14 each, so only the 3-loser rule fires
  }
  await e.poll();
  assert.equal(st().trades.length, 3);
  e.onTicks([tk(39.16, 300_000)]);
  await e.onCandles([breakout]);
  assert.equal(st().positions.length, 0, "no 4th trade");
  assert.match(st().stoppedMsg.paper!, /3 losing/);
});

test("engine: page mode LIVE stays paper unless TRADER_BREAKOUT_LIVE is set", async () => {
  const { e, env, st } = setup("live", false);
  e.onTicks([tk(39.16, 300_000)]);
  await e.onCandles([breakout]);
  assert.equal(env.broker.calls.place, 0);
  assert.equal(st().positions[0].live, false);
});

test("engine (live, long): entry, exchange stop, stop to entry, half sale with the stop shrunk first, trailing exit by converting the stop", async () => {
  const { env, e, st } = setup("live");
  const b = env.broker;
  e.onTicks([tk(39.16, 300_000)]);
  await e.onCandles([breakout]);
  const buy = b.orders[0];
  assert.deepEqual([buy.transaction_type, buy.quantity, buy.price], ["BUY", 30, 39.2]);
  b.fill(buy.order_id, 30, 39.18);
  b.positions = [{ tradingsymbol: "DHAN", product: "MIS", quantity: 30 }];
  env.clock.advance(3);
  await e.poll();
  const sl = b.orders[1];
  assert.deepEqual([sl.transaction_type, sl.quantity, sl.status], ["SELL", 30, "TRIGGER PENDING"]);
  env.clock.set("13:15"); env.clock.advance(2);
  e.onTicks([tk(40.47, 400_000)]); e.onTicks([tk(40.3, 410_000)]);
  await e.onCandles([cl(101, C("13:10", 39.2, 40.47, 39.1, 40.3, 90_000), [dhan], 39.14)]);
  const mods = b.log.filter((x) => x.op === "modify").map((x) => x.args as Record<string, unknown>);
  assert.equal(mods[0].trigger_price, 39.18, "stop moved to the entry");
  assert.equal(mods[1].quantity, 15, "stop shrunk to the half that stays BEFORE the half is sold");
  const half = b.orders[2];
  assert.deepEqual([half.transaction_type, half.quantity], ["SELL", 15]);
  b.fill(half.order_id, 15, 40.28);
  b.positions = [{ tradingsymbol: "DHAN", product: "MIS", quantity: 15 }];
  env.clock.advance(2);
  await e.poll();
  assert.deepEqual([st().positions[0].qty, st().positions[0].halfDone], [15, true]);
  env.clock.set("14:10"); env.clock.advance(2);
  e.onTicks([tk(42.84, 900_000)]);
  await e.onCandles([cl(101, C("14:05", 43.3, 43.3, 42.8, 42.84, 1000), prev3, 44)]);
  assert.equal(b.orders.length, 3, "the stop order itself became the exit: no new sell order");
  const conv = b.log.filter((x) => x.op === "modify").map((x) => x.args as Record<string, unknown>).pop()!;
  assert.deepEqual([conv.id, conv.order_type, conv.quantity], [sl.order_id, "LIMIT", 15]);
  b.fill(sl.order_id, 15, 42.8);
  b.positions = [];
  env.clock.advance(2);
  await e.poll();
  assert.equal(st().positions.length, 0);
  assert.equal(st().trades[0].qty, 30);
  const sold = b.orders.filter((o) => o.transaction_type === "SELL" && o.status === "COMPLETE").reduce((a, o) => a + o.filled_quantity, 0);
  assert.equal(sold, 30, "exactly the shares bought were sold");
});

test("engine (live, short): SELL entry, BUY stop above the signal high, BUY exit on a failed breakdown; a refused short is skipped", async () => {
  const { env, e, st } = setup("live", true, "11:05");
  const b = env.broker;
  const t = (last: number) => tk(last, 500_000, { token: 102, atp: 100.5, prevClose: 102, bid: last, ask: last + 0.05 });
  e.onTicks([t(99)]);
  await e.onCandles([cl(102, red, [], 103, 99.5)]);
  assert.deepEqual([b.orders[0].transaction_type, b.orders[0].price, b.orders[0].quantity], ["SELL", 98.9, 8]);
  b.fill(b.orders[0].order_id, 8, 98.95);
  b.positions = [{ tradingsymbol: "SHRT", product: "MIS", quantity: -8 }];
  env.clock.advance(3);
  await e.poll();
  const slPlace = b.log.filter((x) => x.op === "place")[1].args as Record<string, unknown>;
  assert.deepEqual([slPlace.transaction_type, slPlace.order_type, slPlace.trigger_price, slPlace.quantity], ["BUY", "SL", 100.65, 8]);
  env.clock.set("11:15"); env.clock.advance(2);
  e.onTicks([t(100.6)]);
  await e.onCandles([cl(102, C("11:10", 99.8, 100.62, 99.7, 100.6, 1000), [red], 101.2, 98.9)]); // closes above VWAP 100.5 before 1R
  const conv = b.log.filter((x) => x.op === "modify").pop()!.args as Record<string, unknown>;
  assert.deepEqual([conv.order_type, conv.quantity], ["LIMIT", 8]);
  assert.ok(Number(conv.price) > 100.65, "buy-back limit above the offer");
  assert.match(st().positions[0].wantAll!, /failed breakout/);

  const s2 = setup("live", true, "11:05");
  s2.d.orderMargin = async () => { throw new Error("Short selling not allowed for this instrument"); };
  s2.e.onTicks([t(99)]);
  await s2.e.onCandles([cl(102, red, [], 103, 99.5)]);
  assert.equal(s2.env.broker.calls.place, 0, "4.9: not allowed to short -> skipped");
  assert.match(s2.journal().find((x) => x.kind === "signal").reason, /margin check failed/);
});

test("engine (live): an entry not filled in 2 minutes is cancelled", async () => {
  const { env, e, st } = setup("live");
  e.onTicks([tk(39.16, 300_000)]);
  await e.onCandles([breakout]);
  env.clock.advance(60); await e.poll();
  assert.equal(env.broker.calls.cancel, 0);
  env.clock.advance(65); await e.poll();
  assert.equal(env.broker.orders[0].status, "CANCELLED");
  env.clock.advance(2); await e.poll();
  assert.equal(st().positions.length, 0);
  assert.ok(existsSync(path.join(env.dir, "signals-2026-11-12.jsonl")));
});

test("engine: everything still open is closed at 15:10 (6.7)", async () => {
  const { env, e, st } = setup("paper");
  e.onTicks([tk(39.16, 300_000)]);
  await e.onCandles([breakout]);
  env.clock.set("15:10");
  e.onTicks([tk(39.5, 300_000)]);
  await e.poll();
  assert.equal(st().trades[0].reason, "square-off 15:10");
});

test("backtest: the same rules on 5-minute history (entry on the next candle, half at 2R, trailing rest), longs and shorts", async () => {
  const { simulateStock, portfolio } = await import("../scripts/backtest");
  const slots: string[] = [];
  for (let m = 9 * 60 + 15; m < 15 * 60 + 30; m += 5) slots.push(`${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
  const quiet = () => { const rows: (string | number)[][] = []; for (let d = 1; d <= 21; d++) for (const s of slots) rows.push([`2026-10-${String(d).padStart(2, "0")}T${s}:00+0530`, 100, 100.2, 99.8, 100, 10_000]); return rows; };
  const day = "2026-10-22";
  // Long: breakout at 11:00, runs up, then closes below the 3-candle low.
  const up = quiet(); let px = 100;
  for (const s of slots) {
    if (s === "11:00") { up.push([`${day}T${s}:00+0530`, 100, 101.1, 99.9, 101, 80_000]); px = 101; continue; }
    if (s > "11:00" && s <= "11:30") { px += 1; up.push([`${day}T${s}:00+0530`, px - 0.8, px + 0.2, px - 1, px, 30_000]); continue; }
    if (s === "11:35") { up.push([`${day}T${s}:00+0530`, px, px, px - 4.5, px - 4, 30_000]); px -= 4; continue; }
    up.push([`${day}T${s}:00+0530`, px, px + 0.1, px - 0.1, px, 10_000]);
  }
  const l = simulateStock("UP", up, 20, 0.05, cfg, day);
  assert.equal(l.length, 1);
  assert.deepEqual([l[0].side, l[0].entry, l[0].qty, l[0].rMult], ["long", 101.15, 11, 1.77]); // 5 at 104 + 6 at 103 on R 1.30
  assert.match(l[0].exitReason, /trailing/);
  // Short: mirror image.
  const dn = quiet(); px = 100;
  for (const s of slots) {
    if (s === "11:00") { dn.push([`${day}T${s}:00+0530`, 100, 100.1, 98.9, 99, 80_000]); px = 99; continue; }
    if (s > "11:00" && s <= "11:30") { px -= 1; dn.push([`${day}T${s}:00+0530`, px + 0.8, px + 1, px - 0.2, px, 30_000]); continue; }
    if (s === "11:35") { dn.push([`${day}T${s}:00+0530`, px, px + 4.5, px, px + 4, 30_000]); px += 4; continue; }
    dn.push([`${day}T${s}:00+0530`, px, px + 0.1, px - 0.1, px, 10_000]);
  }
  const sh = simulateStock("DN", dn, 20, 0.05, cfg, day);
  assert.equal(sh.length, 1);
  assert.equal(sh[0].side, "short");
  assert.ok(sh[0].rMult > 1.5 && sh[0].net > 0, JSON.stringify(sh[0]));
  assert.equal(portfolio([...l, ...sh], cfg).taken.length, 2);
});

// ---------- live choices ----------
test("1R stop covers the charges: a winner that falls back cannot end as a net loss", async () => {
  const { env, e, st } = setup("paper", true, "13:10", { beCoverCharges: true });
  e.onTicks([tk(39.16, 300_000)]);
  await e.onCandles([breakout]);
  env.clock.set("13:15"); env.clock.advance(2);
  e.onTicks([tk(39.7, 400_000)]);
  await e.onCandles([cl(101, C("13:10", 39.2, 39.7, 39.1, 39.65, 90_000), [dhan], 39.14)]);
  assert.equal(st().positions[0].stop, 39.21, "entry 39.16 + ~Rs 0.04/share charges, rounded up to the tick");
  e.onTicks([tk(39.21, 410_000)]); // falls back to the raised stop
  await e.poll();
  assert.ok(st().trades[0].pnl >= 0, `net ${st().trades[0].pnl}`);
});

test("manual trading: orders/positions you place by hand never stop the bot; it just leaves those stocks alone", async () => {
  const { env, e, st } = setup("live");
  const b = env.broker;
  b.add({ order_id: "M1", tradingsymbol: "DHAN", transaction_type: "BUY", status: "COMPLETE", tag: null as unknown as string, filled_quantity: 5, quantity: 5, average_price: 39 });
  b.add({ order_id: "M2", tradingsymbol: "OTHER", transaction_type: "BUY", status: "COMPLETE", tag: null as unknown as string, filled_quantity: 5, quantity: 5, average_price: 50 });
  b.positions = [{ tradingsymbol: "OTHER", product: "MIS", quantity: 5 }, { tradingsymbol: "DHAN", product: "MIS", quantity: 5 }];
  await e.poll();
  e.onTicks([tk(39.16, 300_000)]);
  await e.onCandles([breakout]);
  assert.equal(b.calls.place, 0, "DHAN is traded by hand: skipped");
  const t = (last: number) => tk(last, 500_000, { token: 102, atp: 100.5, prevClose: 102, bid: last, ask: last + 0.05 });
  env.clock.set("11:05"); env.clock.advance(2);
  e.onTicks([t(99)]);
  await e.onCandles([cl(102, red, [], 103, 99.5)]);
  assert.equal(b.calls.place, 1, "other stocks are still traded despite your manual positions");
  assert.equal(st().stoppedMsg.live, undefined);
});

test("live with BRK_LIVE_DAY_LIMITS=false: losing trades never stop new entries; BRK_ONE_PER_STOCK=false allows a stock again", async () => {
  const { e, st, env } = setup("live", true, "13:10", { liveDayLimits: false, onePerStock: false });
  (e as unknown as { st: BState }).st = { date: "2026-11-12", engine: "breakout", positions: [], trades: [], traded: { live: ["DHAN"] }, losers: { live: 5 }, stoppedMsg: {} };
  e.onTicks([tk(39.16, 300_000)]);
  await e.onCandles([breakout]);
  assert.equal(env.broker.calls.place, 1, "5 losers and DHAN already traded today, still buys");
  assert.equal(st().stoppedMsg.live, undefined);
});

test("swap: all slots full and a much stronger signal closes the weakest trade to take it", async () => {
  const { env, e, st } = setup("paper", true, "13:10", { swap: true, swapVolX: 8, maxPositions: 1 });
  e.onTicks([tk(39.16, 300_000)]);
  await e.onCandles([breakout]); // DHAN open, 8.65x
  assert.equal(st().positions.length, 1);
  const t = (last: number) => tk(last, 500_000, { token: 102, atp: 100.5, prevClose: 102, bid: last, ask: last + 0.05 });
  e.onTicks([t(99)]);
  await e.onCandles([cl(102, red, [], 103, 99.5)]); // SHRT 6.67x: not strong enough
  assert.deepEqual(st().positions.map((p) => p.symbol), ["DHAN"]);
  e.onTicks([t(99)]);
  await e.onCandles([cl(102, { ...red, v: 300_000 }, [], 103, 99.5)]); // 10x, but DHAN was bought seconds ago
  assert.deepEqual(st().positions.map((p) => p.symbol), ["DHAN"], "a trade younger than swapMinHoldMin is never swapped out");
  env.clock.advance(10 * 60);
  e.onTicks([t(99)]);
  await e.onCandles([cl(102, { ...red, v: 300_000 }, [], 103, 99.5)]); // 10x, DHAN now 10 min old
  assert.deepEqual(st().positions.map((p) => p.symbol), ["SHRT"]);
  assert.match(st().trades[0].whySell!, /swapped out/);
});

test("swap: a stronger signal that cannot be entered (stop too far) never closes the open trade", async () => {
  const { env, e, st, journal } = setup("paper", true, "13:10", { swap: true, swapVolX: 8, maxPositions: 1 });
  e.onTicks([tk(39.16, 300_000)]);
  await e.onCandles([breakout]);
  env.clock.advance(15 * 60);
  const t = (last: number) => tk(last, 500_000, { token: 102, atp: 100.5, prevClose: 102, bid: last, ask: last + 0.05 });
  e.onTicks([t(99)]);
  await e.onCandles([cl(102, { ...red, h: 103, v: 300_000 }, [], 104, 99.5)]); // stop above 103 is > 2% from 99: refused
  assert.deepEqual(st().positions.map((p) => p.symbol), ["DHAN"]);
  assert.equal(st().trades.length, 0);
  assert.match(journal().filter((j) => j.symbol === "SHRT").at(-1).reason, /stop .* from the entry/);
});

test("ETFs are not stocks: skipped by name (Kite lists them as EQ)", async () => {
  const { isFund } = await import("../lib/strategy");
  for (const n of ["ICICI PRUDENTIAL NIFTY AUTO ETF", "NIPPON INDIA ETF NIFTY 50 BEES", "UTI NIFTY 50 ETF", "CPSE ETF"]) assert.ok(isFund(n), n);
  for (const n of ["TATA COMMUNICATIONS", "BETA DRUGS", "GOLDIAM INTERNATIONAL", "PETRONET LNG", undefined]) assert.equal(isFund(n), false, String(n));
});
