import { test } from "node:test";
import assert from "node:assert/strict";
import { Trader, tcfg, fees, type Pos } from "../lib/trader";
import { makeEnv, quote, ist } from "./fakeBroker";

const basePos = (o: Partial<Pos>): Pos => ({ id: "X-1", symbol: "AAA", live: false, qty: 10, entry: 100, state: "open", stop: 99, target: 115, high: 100, entryT: ist("10:00").getTime(), ...o } as Pos);
const mk = (env: ReturnType<typeof makeEnv>, over: Record<string, unknown> = {}) => new Trader(env.deps, () => ({ ...tcfg(), ...over }) as ReturnType<typeof tcfg>);

test("charges: a ~₹2,650 round trip costs about 0.106%", () => {
  const f = fees(2650, 2650);
  assert.ok(f / 2650 * 100 > 0.09 && f / 2650 * 100 < 0.12, `got ${(f / 2650 * 100).toFixed(3)}%`);
});

test("daily loss limit: halts, closes open positions, blocks new entries (includes unrealised loss and charges)", async () => {
  const env = makeEnv();
  env.control({ mode: "paper" });
  env.seed({ positions: [basePos({ qty: 100, entry: 100, stop: 90 })] });
  env.quotes["NSE:AAA"] = quote(98);                      // -200 unrealised on 100 shares
  const t = mk(env, { killLoss: 100 });
  await t.tick();
  const s = env.state();
  assert.ok(s.halted.paper, "paper mode must be halted");
  assert.equal(s.positions.length, 0);
  assert.equal(s.trades[0].reason, "risk halt");
  assert.ok(s.trades[0].pnl < -200, "loss includes charges");
  env.clock.advance(5);
  await t.tick();
  assert.equal(env.state().positions.length, 0, "no new entry after the limit");
  assert.equal(env.broker.calls.place, 0, "paper mode never places an order");
});

test("end of day: everything is closed from 15:10", async () => {
  const env = makeEnv("15:11");
  env.control({ mode: "paper" });
  env.seed({ positions: [basePos({})] });
  env.quotes["NSE:AAA"] = quote(100.5);
  await mk(env).tick();
  assert.equal(env.state().trades[0].reason, "end of day");
});

test("stop loss: software stop closes the trade only once price is beyond the stop", async () => {
  const env = makeEnv();
  env.control({ mode: "paper" });
  env.seed({ positions: [basePos({ stop: 99 })] });
  env.quotes["NSE:AAA"] = quote(98.9);                    // below the stop but inside its 0.3% buffer
  const t = mk(env);
  await t.tick();
  assert.equal(env.state().positions.length, 1, "inside the buffer: still open");
  env.quotes["NSE:AAA"] = quote(98.6);
  env.clock.advance(5);
  await t.tick();
  assert.equal(env.state().trades[0].reason, "stop (software)");
});

test("trailing stop: moves up with the high, never down", async () => {
  const env = makeEnv();
  env.control({ mode: "paper" });
  env.seed({ positions: [basePos({ stop: 99, high: 100 })] });
  env.quotes["NSE:AAA"] = quote(102, { avg: 101 });
  const t = mk(env);
  await t.tick();
  const stop1 = env.state().positions[0].stop;
  assert.ok(stop1 >= 100.9 && stop1 <= 101.1, `trailing 1% below the 102 high, got ${stop1}`);
  env.quotes["NSE:AAA"] = quote(101.2, { avg: 101 });
  env.clock.advance(5);
  await t.tick();
  assert.equal(env.state().positions[0].stop, stop1, "stop must not move down");
});

test("sizing + aggregate risk: size comes from the 1% stop, one entry per stock, paper never touches the broker", async () => {
  const env = makeEnv("10:00");
  env.control({ mode: "paper" });
  env.seed({});
  const t = mk(env);
  let price = 102;
  for (let i = 0; i < 45; i++) {
    price += 0.012;                                         // slow steady rise, always at its high
    env.quotes["NSE:AAA"] = quote(+price.toFixed(2), { avg: 101.4 });
    await t.tick();
    env.clock.advance(5);
  }
  const s = env.state();
  assert.equal(s.positions.length + s.trades.length, 1, "exactly one entry for one stock");
  const p = s.positions[0];
  assert.ok(p, "an entry should have happened");
  const riskRupees = (p.entry - p.stop) * p.qty;
  assert.ok(riskRupees <= 30.5, `risk ₹${riskRupees.toFixed(2)} must not exceed ₹30 (half size)`);
  assert.ok(riskRupees > 20, `risk ₹${riskRupees.toFixed(2)} should be close to ₹30, not tiny`);
  assert.equal(env.broker.calls.place, 0, "paper mode must never place an order");
});

test("rejects stale/duplicate snapshots", { todo: "not implemented: the 3-check confirmation counts ticks, not distinct quote updates" }, () => {});

// ---------------------------------------------------------------- live-path tests against an unreliable broker
const livePos = (broker: ReturnType<typeof makeEnv>["broker"], over: Partial<Pos> = {}) => {
  broker.add({ order_id: "900", tradingsymbol: "AAA", transaction_type: "SELL", status: "TRIGGER PENDING", quantity: 10, price: 98.5 });
  return basePos({ live: true, slId: "900", entryOrderId: "899", ...over });
};

test("live exit: the stop is converted into the exit in ONE call and is never cancelled", async () => {
  const env = makeEnv();
  env.control({ mode: "live", flatten: true });
  env.seed({ positions: [livePos(env.broker)] });
  env.quotes["NSE:AAA"] = quote(100.2);
  env.broker.positions = [{ tradingsymbol: "AAA", product: "MIS", quantity: 10 }];
  await mk(env).tick();
  assert.equal(env.broker.calls.cancel, 0, "the protective stop must not be cancelled");
  assert.equal(env.broker.calls.place, 0, "no second order is created");
  assert.equal(env.broker.calls.modify, 1);
  assert.equal((env.broker.log[0].args as { order_type: string }).order_type, "LIMIT");
  const p = env.state().positions[0];
  assert.equal(p.state, "exiting");
  assert.equal(p.exitId, "900");
});

test("live exit: if the conversion fails (IP rejected) the stop stays in place", async () => {
  const env = makeEnv();
  env.control({ mode: "live", flatten: true });
  env.seed({ positions: [livePos(env.broker)] });
  env.quotes["NSE:AAA"] = quote(100.2);
  env.broker.positions = [{ tradingsymbol: "AAA", product: "MIS", quantity: 10 }];
  env.broker.failNext("modify", "throw", 2);
  const t = mk(env);
  await t.tick();
  env.clock.advance(5);
  await t.tick();
  assert.equal(env.broker.calls.cancel, 0, "stop untouched after failures");
  assert.equal(env.broker.orders.find((o) => o.order_id === "900")!.status, "TRIGGER PENDING");
  assert.equal(env.state().positions[0].state, "open");
});

test("live exit: a timeout after the broker accepted the exit does not create a second exit", async () => {
  const env = makeEnv();
  env.control({ mode: "live", flatten: true });
  env.seed({ positions: [basePos({ live: true, state: "exiting", exitReason: "manual square-off", entryOrderId: "899" })] });
  env.quotes["NSE:AAA"] = quote(100.2);
  env.broker.positions = [{ tradingsymbol: "AAA", product: "MIS", quantity: 10 }];
  env.broker.failNext("place", "accept-then-throw");
  const t = mk(env);
  await t.tick();                                          // sends the exit; the reply is lost
  assert.equal(env.broker.calls.place, 1);
  env.clock.advance(5);
  await t.tick();                                          // must find the order at the broker, not send another
  env.clock.advance(5);
  await t.tick();
  assert.equal(env.broker.calls.place, 1, "exactly one exit order in total");
  assert.ok(env.state().positions[0].exitId, "the existing order was adopted");
});

test("live entry: a partial fill is sized correctly and gets a stop for the filled quantity only", async () => {
  const env = makeEnv();
  env.control({ mode: "live" });
  env.broker.add({ order_id: "800", tradingsymbol: "AAA", transaction_type: "BUY", status: "CANCELLED", quantity: 10, filled_quantity: 4, average_price: 100.1 });
  env.seed({ positions: [basePos({ live: true, state: "entering", entryOrderId: "800", entryT: ist("10:29").getTime() })] });
  env.quotes["NSE:AAA"] = quote(100.2);
  env.broker.positions = [{ tradingsymbol: "AAA", product: "MIS", quantity: 4 }];
  await mk(env).tick();
  const p = env.state().positions[0];
  assert.equal(p.state, "open");
  assert.equal(p.qty, 4);
  const stop = env.broker.log.find((l) => l.op === "place")!.args as { quantity: number; transaction_type: string };
  assert.equal(stop.quantity, 4);
  assert.equal(stop.transaction_type, "SELL");
});

test("reconcile: an entry order that timed out but was filled is adopted and gets a stop", async () => {
  const env = makeEnv();
  env.control({ mode: "live" });
  env.seed({ unsure: [{ symbol: "AAA", side: "BUY", t: ist("10:29").getTime() }] });
  env.broker.add({ order_id: "700", tradingsymbol: "AAA", transaction_type: "BUY", status: "COMPLETE", quantity: 10, filled_quantity: 10, average_price: 100.2 });
  env.quotes["NSE:AAA"] = quote(100.2);
  env.broker.positions = [{ tradingsymbol: "AAA", product: "MIS", quantity: 10 }];
  await mk(env).tick();
  const s = env.state();
  assert.equal(s.positions.length, 1);
  assert.equal(s.positions[0].qty, 10);
  assert.ok(s.positions[0].slId, "a stop was placed for the recovered position");
  assert.equal((s.unsure ?? []).length, 0);
});

test("reconcile: an unknown broker position stops NEW entries but never force-sells our own positions", async () => {
  const env = makeEnv();
  env.control({ mode: "live" });
  env.seed({ positions: [livePos(env.broker, { entryT: ist("10:20").getTime() })] });
  env.quotes["NSE:AAA"] = quote(100.2);
  env.broker.positions = [{ tradingsymbol: "AAA", product: "MIS", quantity: 10 }, { tradingsymbol: "ZZZ", product: "MIS", quantity: 7 }];
  const t = mk(env);
  await t.tick();
  assert.equal(env.state().entryLock?.live, undefined, "a single sighting could be a lagging positions list: no action yet");
  env.clock.advance(61);
  await t.tick();
  assert.match(env.state().entryLock?.live ?? "", /Untracked/);
  assert.equal(env.state().halted.live, undefined, "must not trigger the risk halt that flattens everything");
  const p = env.state().positions[0];
  assert.equal(p.state, "open", "our own position keeps running with its stop");
  assert.equal(env.broker.calls.cancel + env.broker.calls.place + env.broker.calls.modify, 0);
});

test("reconcile: flat at the broker is confirmed twice, then the leftover stop order is cancelled before recording", async () => {
  const env = makeEnv();
  env.control({ mode: "live" });
  env.seed({ positions: [livePos(env.broker, { entryT: ist("10:00").getTime() })] });
  env.quotes["NSE:AAA"] = quote(100.2);
  env.broker.positions = [];
  const t = mk(env);
  await t.tick();
  assert.equal(env.state().positions.length, 1, "one empty answer is not enough");
  env.clock.advance(61);
  await t.tick();
  assert.equal(env.state().positions.length, 0);
  assert.equal(env.state().trades[0].reason, "reconciled (flat at broker)");
  assert.equal(env.broker.orders.find((o) => o.order_id === "900")!.status, "CANCELLED", "the resting stop must not be left behind");
});

test("live exit: a partly filled, then cancelled exit sends only the remaining quantity", async () => {
  const env = makeEnv();
  env.control({ mode: "live", flatten: true });
  env.broker.add({ order_id: "950", tradingsymbol: "AAA", transaction_type: "SELL", status: "CANCELLED", quantity: 100, filled_quantity: 40, average_price: 100.3 });
  env.seed({ positions: [basePos({ live: true, qty: 100, state: "exiting", exitId: "950", exitReason: "manual square-off", entryOrderId: "899" })] });
  env.quotes["NSE:AAA"] = quote(100.2);
  env.broker.positions = [{ tradingsymbol: "AAA", product: "MIS", quantity: 60 }];
  await mk(env).tick();
  const s = env.state();
  assert.equal(s.trades.length, 1);
  assert.equal(s.trades[0].qty, 40, "the filled part is booked");
  assert.equal(s.positions[0].qty, 60);
  const placed = env.broker.log.filter((l) => l.op === "place");
  assert.equal(placed.length, 1);
  assert.equal((placed[0].args as { quantity: number }).quantity, 60, "never the full 100 again");
});

test("live exit: an orphan stop (placement reply lost) is converted instead of a second sell being sent", async () => {
  const env = makeEnv();
  env.control({ mode: "live", flatten: true });
  env.broker.add({ order_id: "960", tradingsymbol: "AAA", transaction_type: "SELL", status: "TRIGGER PENDING", quantity: 10, price: 98.5 });
  env.seed({ positions: [basePos({ live: true, entryOrderId: "899", entryT: ist("10:29").getTime() })] }); // slId was lost
  env.quotes["NSE:AAA"] = quote(100.2);
  env.broker.positions = [{ tradingsymbol: "AAA", product: "MIS", quantity: 10 }];
  await mk(env).tick();
  assert.equal(env.broker.calls.place, 0, "no new sell while a stop order is resting");
  assert.equal(env.broker.calls.modify, 1);
  assert.equal(env.state().positions[0].exitId, "960");
});

test("settings fingerprint: a settings change on a day already in progress is logged", async () => {
  const env = makeEnv();
  env.control({ mode: "paper" });
  env.seed({ cfgHash: "oldhash000" });
  env.quotes["NSE:AAA"] = quote(100.2);
  await mk(env).tick();
  assert.ok(env.activity().some((a) => /SETTINGS CHANGED/.test(a.msg)));
});

// ---- "surge" settings (a discretionary trader's manual method, paper only) ----
const SURGE_EXIT = { stopPct: 3, breakevenPct: 0, trailStart: 1, trailPct: 2, trail4Pct: 2, trail7Pct: 2, targetPct: 30, circuitExitPct: 0.5, flowExit: false };

test("surge: stop stays 3% below the buy price until the trade is up 1%, then follows 2% below the high", async () => {
  const env = makeEnv();
  env.control({ mode: "paper" });
  env.seed({ positions: [basePos({ stop: 97, high: 100, target: 130 })] });
  env.quotes["NSE:AAA"] = quote(100.8);
  const t = mk(env, SURGE_EXIT);
  await t.tick();
  assert.equal(env.state().positions[0].stop, 97, "not yet up 1%: stop unchanged");
  env.quotes["NSE:AAA"] = quote(106);
  env.clock.advance(5);
  await t.tick();
  const stop = env.state().positions[0].stop;
  assert.ok(stop >= 103.8 && stop <= 103.9, `2% below the 106 high, got ${stop}`);
  env.quotes["NSE:AAA"] = quote(103.4);                   // fell more than 2% from the high
  env.clock.advance(5);
  await t.tick();
  const tr = env.state().trades[0];
  assert.equal(tr.reason, "stop (software)");
  assert.ok(tr.pnl > 0, "the trade still closes with a gain");
});

test("surge: sells just below the upper circuit", async () => {
  const env = makeEnv();
  env.control({ mode: "paper" });
  env.seed({ positions: [basePos({ stop: 97, high: 100, target: 130 })] });
  env.quotes["NSE:AAA"] = { ...quote(119.6), upper_circuit_limit: 120 };
  await mk(env, SURGE_EXIT).tick();
  assert.equal(env.state().trades[0].reason, "upper circuit");
});

test("surge: paper sizing uses the broker's real margin, so a stock with no leverage gets a smaller position", async () => {
  const env = makeEnv("10:00");
  env.control({ mode: "paper" });
  env.seed({});
  env.deps.orderMargin = async (_t, o) => ({ total: o.qty * o.price, leverage: 1 }); // no leverage for this stock
  const t = mk(env, { ...SURGE_EXIT, capital: 2000, leverage: 5, paperLev: 5, realMargin: true, maxPositions: 2, maxPosExposure: 5000, riskPerTrade: 1e6, totalRisk: 1e9, minRiskRoom: 0, minChg: 5, maxChg: 17, maxVwapDistPct: 0, runnerRvol: 0, killLoss: 1000 });
  let price = 108;
  for (let i = 0; i < 40 && !env.state().positions?.length; i++) {
    price = +(price + 0.05).toFixed(2);
    env.quotes["NSE:AAA"] = { ...quote(price, { avg: price * 0.99, bq: 8000, aq: 2000 }), upper_circuit_limit: 120 };
    await t.tick();
    env.clock.advance(5);
  }
  const p = env.state().positions[0];
  assert.ok(p, "a position was opened");
  assert.ok(p.qty * p.entry <= 2000, `without leverage the position cannot exceed the ₹2,000 capital, got ₹${p.qty * p.entry}`);
  assert.ok(Math.abs(p.stop - p.entry * 0.97) < 0.06, `stop 3% below the buy price, got ${p.stop} for entry ${p.entry}`);
  assert.equal(env.broker.calls.place, 0, "paper never places an order");
});
