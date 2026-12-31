import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MomentumEngine, mcfg, resetLiveRegistry, type MCfg, type MCtl, type MBroker } from "../lib/momentum/engine";
import { readSetting, writeSetting } from "../lib/momentum/botControl";
import type { Tick } from "../lib/breakout/candles";
import { FakeBroker, ist } from "./fakeBroker";

// Previous close 100, 20% band. The same entry pattern as momentum.test.ts: 18 seconds of buying at 108 => a long entry at the offer.
const STOCK = { token: 1, symbol: "RUNNER", prevClose: 100, upperCircuit: 120, lowerCircuit: 80, tick: 0.05 };
const cfg: MCfg = { ...mcfg(), capital: 10_000, leverage: 5, maxPositions: 3, dayLoss: 0, longs: true, shorts: true };

let seq = 0;
function setup(c: Partial<MCtl> = {}, mis: Record<string, number> | null = { RUNNER: 5 }, keep?: { dir: string; broker: FakeBroker; t: number }) {
  resetLiveRegistry();
  const dir = keep?.dir ?? mkdtempSync(path.join(os.tmpdir(), "momentum-live-"));
  let t = keep?.t ?? ist("10:00").getTime();
  const broker = keep?.broker ?? new FakeBroker(() => new Date(t));
  const ctl: MCtl = { mode: "live", budget: 3_000, maxLoss: 300, ...c };
  const b: MBroker = {
    token: () => "tok", place: broker.place, cancel: broker.cancel, modify: broker.modify, orders: async () => broker.orders,
    orderMargin: async (_t, o) => ({ total: (o.qty * o.price) / 5, leverage: 5 }), liveBalance: async () => 1_000_000, brokerPositions: async () => broker.positions,
  };
  let paperN = 0;
  const e = new MomentumEngine(`live-test-${++seq}`, { now: () => new Date(t), dir: () => dir, ctl: () => ctl, broker: b, toPaper: () => { paperN++; ctl.mode = "paper"; } }, () => cfg);
  e.setUniverse([STOCK]);
  if (mis) e.setMis(mis);
  let vol = 1_000_000;
  const tick = (last: number, o: { buy?: number } = {}) => {
    vol += Math.abs(o.buy ?? 10_000);
    const tk: Tick = { token: 1, last, volume: vol, atp: 104, totBuy: 300_000, totSell: 100_000, dayHigh: last, dayLow: 95, prevClose: 100, bid: last - 0.05, ask: last };
    e.onTicks([tk]);
    t += 1000;
  };
  /** Let the async order handling run: poll + sync a few times, one second apart. */
  const run = async (n = 1) => { for (let i = 0; i < n; i++) { e.poll(); await e.syncLive(); t += 1000; } };
  const enter = async () => { for (let i = 0; i < 18; i++) tick(108); await run(); };
  return { e, tick, run, enter, broker, ctl, dir, paperCalls: () => paperN, now: () => t, at: (hhmm: string) => { t = ist(hhmm).getTime(); } };
}
const wait = () => new Promise((r) => setTimeout(r, 5)); // placeEntry is fire-and-forget: let its promise chain finish

test("live: the entry is a marketable LIMIT order sized from today's budget, not yet a position until Zerodha fills it", async () => {
  const { e, enter, broker } = setup();
  await enter(); await wait();
  const o = broker.orders[0];
  assert.ok(o, "an order was sent");
  assert.equal(o.transaction_type, "BUY");
  assert.equal((o as unknown as { order_type: string }).order_type, "LIMIT");
  assert.ok(o.price > 108 && o.price <= 108.4, `priced just through the offer: ${o.price}`);
  assert.equal(o.quantity, Math.floor((3_000 * 5) / 3 / o.price), "budget 3,000 x 5 over 3 positions");
  const p = e.state().positions[0];
  assert.equal(p.state, "entering");
  assert.equal(e.state().trades.length, 0);
});

test("live: fill -> exchange stop placed; trailing moves the stop; a stop-out becomes the exit order and a LIVE trade is recorded", async () => {
  const { e, tick, run, enter, broker } = setup();
  await enter(); await wait();
  const entryId = broker.orders[0].order_id;
  broker.fill(entryId, broker.orders[0].quantity, 108);
  await run(2);
  const p = e.state().positions[0];
  assert.equal(p.state, "open");
  assert.equal(p.entry, 108);
  const sl = broker.orders.find((o) => (o as unknown as { order_type: string }).order_type === "SL");
  assert.ok(sl, "a stop order rests at the exchange");
  assert.equal(sl.transaction_type, "SELL");
  assert.equal(p.slTrigger, 105.8, "2% below the fill, rounded down to the 0.05 tick");
  for (const px of [112, 114]) tick(px);
  await run(12); // the exchange stop moves at most every 10 s
  assert.ok((p.slTrigger ?? 0) > 105.8, `the exchange stop followed the price: ${p.slTrigger}`);
  tick(110); // more than 2% below the 114 high
  assert.equal(e.state().positions[0].wantExit ? true : false, true, "exit decided");
  await run(1);
  assert.equal(e.state().positions[0].state, "exiting");
  assert.equal(broker.calls.place, 2, "entry + stop only: the stop was converted, no third order");
  const exitId = e.state().positions[0].exitId!;
  broker.fill(exitId, broker.orders[0].quantity, 110.4);
  await run(1);
  assert.equal(e.state().positions.length, 0);
  const t = e.state().trades[0];
  assert.equal(t.live, true);
  assert.equal(t.exit, 110.4);
  assert.ok(t.pnl > 0 && t.fees > 0);
});

test("live: an entry that does not fill is cancelled after a few seconds", async () => {
  const { e, run, enter, broker } = setup();
  await enter(); await wait();
  await run(8);
  assert.equal(broker.calls.cancel, 1);
  assert.equal(broker.orders[0].status, "CANCELLED");
  assert.equal(e.state().positions.length, 0, "nothing bought, nothing tracked");
});

test("live: a partial fill that is then cancelled is kept and protected", async () => {
  const { e, run, enter, broker } = setup();
  await enter(); await wait();
  broker.fill(broker.orders[0].order_id, 3, 108, false);
  await run(8);
  const p = e.state().positions[0];
  assert.equal(p?.qty, 3);
  assert.equal(p.state, "open");
});

test("live: if the order reply is lost, the order found at the broker is adopted (no second order)", async () => {
  const { e, run, enter, broker } = setup();
  broker.failNext("place", "accept-then-throw");
  await enter(); await wait();
  assert.equal(e.state().positions[0].unsure, true);
  await run(1);
  assert.equal(e.state().positions[0].entryOrderId, broker.orders[0].order_id);
  assert.equal(broker.calls.place, 1);
});

test("live: a rejected entry leaves nothing behind and does not use up the stock's entries", async () => {
  const { e, run, enter, broker } = setup();
  await enter(); await wait();
  broker.orders[0].status = "REJECTED";
  await run(1);
  assert.equal(e.state().positions.length, 0);
  assert.equal(e.state().entries.RUNNER, 0);
});

test("live: the day's real loss limit sells everything and stops new trades", async () => {
  const { e, tick, run, enter, broker } = setup({ maxLoss: 50 });
  await enter(); await wait();
  broker.fill(broker.orders[0].order_id, broker.orders[0].quantity, 108);
  await run(2);
  tick(106.8); // about -1.2 x 46 shares = -Rs 55: through the limit, before the 2% stop (105.8)
  e.poll();
  assert.ok(e.state().liveStopped, "stopped");
  assert.equal(e.state().positions[0].wantExit, "daily loss limit reached");
  await run(1);
  assert.equal(e.state().positions[0].state, "exiting");
  for (let i = 0; i < 25; i++) tick(108);
  assert.equal(e.state().positions.length, 1, "no new trade today");
});

test("live: at the loss limit it sells everything real, then a minute later carries on as paper with the same budget", async () => {
  const { e, tick, run, enter, broker, ctl, paperCalls, at } = setup({ maxLoss: 50 });
  await enter(); await wait();
  const qty = broker.orders[0].quantity;
  broker.fill(broker.orders[0].order_id, qty, 108);
  await run(2);
  tick(106.8);
  e.poll();
  assert.ok(e.state().liveLossAt, "limit reached");
  await run(1);
  broker.fill(e.state().positions[0].exitId!, qty, 106.8);
  await run(1);
  assert.equal(e.state().positions.length, 0, "the real position is closed");
  assert.equal(e.state().trades[0].live, true);
  assert.equal(paperCalls(), 0, "not switched yet: it waits a minute");
  assert.equal(ctl.mode, "live");
  await run(65);
  assert.equal(paperCalls(), 1, "switched to paper once");
  assert.equal(ctl.mode, "paper");
  assert.equal(ctl.budget, 3_000, "same budget");
  assert.equal(e.state().liveSwitched, true);
  const placed = broker.calls.place;
  at("10:30"); // past the same-stock cool-down
  for (let i = 0; i < 25; i++) tick(108);
  await run(2);
  const paper = e.state().positions.filter((p) => !p.live);
  assert.equal(paper.length, 1, "a new PAPER trade is taken after the switch");
  assert.equal(broker.calls.place, placed, "and no real order is sent");
  assert.equal(paperCalls(), 1);
});

test("live: if real orders are still open after the limit, it stays live (no switch) until they are closed", async () => {
  const { e, tick, run, enter, broker, paperCalls } = setup({ maxLoss: 50 });
  await enter(); await wait();
  broker.fill(broker.orders[0].order_id, broker.orders[0].quantity, 108);
  await run(2);
  tick(106.8);
  e.poll();
  await run(90); // the exit order never fills
  assert.equal(paperCalls(), 0, "a real position is still open: not switched");
});

test("live: your square-off button closes the real position", async () => {
  const { e, run, enter, broker, ctl, tick } = setup();
  await enter(); await wait();
  broker.fill(broker.orders[0].order_id, broker.orders[0].quantity, 108);
  await run(2);
  tick(108.5);
  ctl.flattenAt = ist("10:00").getTime() + 40_000 + 1; // "now"
  await run(2);
  assert.equal(e.state().positions[0].state, "exiting");
  assert.match(e.state().positions[0].wantExit!, /square-off button/);
});

test("live: an exit order whose reply was lost is not sent twice", async () => {
  const { e, tick, run, enter, broker } = setup();
  await enter(); await wait();
  broker.fill(broker.orders[0].order_id, broker.orders[0].quantity, 108);
  await run(2);
  const sl = broker.orders.find((o) => (o as unknown as { order_type: string }).order_type === "SL")!;
  sl.status = "CANCELLED"; // the stop is gone: the exit has to be a fresh order
  await run(1);
  broker.failNext("place", "accept-then-throw");
  tick(100);
  await run(3);
  const sells = broker.orders.filter((o) => o.transaction_type === "SELL" && !(o as unknown as { order_type: string }).order_type.startsWith("SL"));
  assert.equal(sells.length, 1, "exactly one exit order exists");
  assert.equal(e.state().positions[0].exitId, sells[0].order_id);
});

test("live: refuses real orders when intraday permission is not known yet, and in 'off' mode takes nothing", async () => {
  const a = setup({}, null);
  await a.enter(); await wait();
  assert.equal(a.broker.calls.place, 0);
  assert.equal(a.e.state().positions.length, 0);
  const b = setup({ mode: "off" });
  await b.enter(); await wait();
  assert.equal(b.broker.calls.place, 0);
  assert.equal(b.e.state().positions.length, 0);
});

test("paper mode never touches the broker, and uses the budget from the page", async () => {
  const { e, enter, broker } = setup({ mode: "paper", budget: 6_000 });
  await enter(); await wait();
  assert.equal(broker.calls.place, 0);
  const p = e.state().positions[0];
  assert.ok(p && !p.live);
  assert.equal(p.qty, Math.floor((6_000 * 5) / 3 / p.entry));
});

test("a stock you hold by hand at Zerodha is left alone", async () => {
  const { e, run, enter, broker } = setup();
  broker.positions = [{ tradingsymbol: "RUNNER", product: "MIS", quantity: 10 }];
  await run(1); // reads the broker's positions
  await enter(); await wait();
  assert.equal(broker.calls.place, 0);
  assert.equal(e.state().positions.length, 0);
});

// ---------- the settings file ----------
test("settings: live lasts only for the day it was switched on, needs a budget, gets a default loss limit", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bots-"));
  const mon = new Date("2026-12-21T05:00:00Z"), tue = new Date("2026-12-22T05:00:00Z");
  assert.equal(readSetting(dir, "x", "2026-12-21").mode, "paper", "default is paper");
  const bad = writeSetting(dir, "x", { mode: "live", budget: 100 }, mon);
  assert.equal(bad.ok, false);
  const ok = writeSetting(dir, "x", { mode: "live", budget: 2_000 }, mon);
  assert.ok(ok.ok && ok.setting.mode === "live" && ok.setting.maxLoss === 100, "default loss limit = Rs 100");
  assert.equal(readSetting(dir, "x", "2026-12-21").mode, "live");
  const next = readSetting(dir, "x", "2026-12-22");
  assert.equal(next.mode, "paper", "back to paper the next day");
  assert.equal(next.liveExpired, true);
  assert.equal(writeSetting(dir, "x", { budget: -5 }, tue).ok, false);
  assert.equal(writeSetting(dir, "x", { mode: "turbo" }, tue).ok, false);
});

test("restart mid-day: a real position is reloaded, still protected, and a later stop fill is booked as a live trade", async () => {
  const a = setup();
  await a.enter(); await wait();
  a.broker.fill(a.broker.orders[0].order_id, a.broker.orders[0].quantity, 108);
  await a.run(2);
  a.e.save();
  const slId = a.e.state().positions[0].slId!;
  // the server restarts: a brand new engine on the same files and the same broker
  const b = setup({}, { RUNNER: 5 }, { dir: a.dir, broker: a.broker, t: a.now() });
  const p = b.e.state().positions[0];
  assert.ok(p && p.live && p.state === "open", "position reloaded as a live open position");
  assert.equal(p.slId, slId, "still tracking the same exchange stop");
  await b.run(2);
  assert.equal(a.broker.calls.place, 2, "nothing was re-sent after the restart");
  // a stock held live by this bot is not mistaken for a hand-held one
  a.broker.positions = [{ tradingsymbol: "RUNNER", product: "MIS", quantity: p.qty }];
  await b.run(20);
  // the exchange stop fires while the bot has no price ticks yet
  const sl = a.broker.orders.find((o) => o.order_id === slId)!;
  a.broker.fill(slId, p.qty, 105.8);
  assert.equal(sl.status, "COMPLETE");
  await b.run(2);
  assert.equal(b.e.state().positions.length, 0);
  const t = b.e.state().trades[0];
  assert.equal(t.live, true);
  assert.equal(t.exit, 105.8);
  assert.match(t.reason, /stop-loss hit at the exchange/);
});

test("restart: an old square-off click is not replayed, and a position whose entry order was still open keeps being tracked", async () => {
  const a = setup({ flattenAt: ist("09:00").getTime() });
  await a.enter(); await wait(); // entry order is sent, not filled
  a.e.save();
  const b = setup({ flattenAt: ist("09:00").getTime() }, { RUNNER: 5 }, { dir: a.dir, broker: a.broker, t: a.now() });
  await b.run(1);
  const p = b.e.state().positions[0];
  assert.equal(p.state, "entering");
  assert.equal(p.wantExit, undefined, "the 09:00 click is long past");
  a.broker.fill(a.broker.orders[0].order_id, a.broker.orders[0].quantity, 108);
  await b.run(2);
  assert.equal(b.e.state().positions[0].state, "open");
});

test("live: Zerodha's limit of 25 changes per order freezes the exchange stop; no more attempts, the software stop keeps trailing", async () => {
  const { e, tick, run, enter, broker } = setup();
  await enter(); await wait();
  broker.fill(broker.orders[0].order_id, broker.orders[0].quantity, 108);
  await run(2);
  broker.modifyError = "NetworkException: Maximum allowed order modifications exceeded.";
  broker.failNext("modify", "throw", 50);
  tick(114); await run(12);
  const p = e.state().positions[0];
  assert.equal(p.slFrozen, true, "frozen after the refusal");
  const calls = broker.calls.modify;
  tick(116); await run(30); tick(118); await run(30);
  assert.equal(broker.calls.modify, calls, "no further attempts at the exchange");
  assert.ok(e.state().positions[0].stop > 114 * 0.98, "the software stop still follows the price");
  assert.equal(e.state().positions[0].state, "open");
});

test("live: the exchange stop is only moved for a real step (0.4%), not on every small rise", async () => {
  const { e, tick, run, enter, broker } = setup();
  await enter(); await wait();
  broker.fill(broker.orders[0].order_id, broker.orders[0].quantity, 108);
  await run(2);
  const before = broker.calls.modify;
  tick(108.3); await run(15); // stop would move about 0.3 (0.28%): too small
  assert.equal(broker.calls.modify, before);
  tick(112); await run(15);
  assert.equal(broker.calls.modify, before + 1);
});
