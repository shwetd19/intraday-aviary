import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { notifyOnce } from "./notify";
import path from "node:path";
import type { Order, Quote } from "./kite";
import { istParts } from "./ist";
import { rvolOf } from "./rvol";

const num = (k: string, d: number) => (process.env[k] ? Number(process.env[k]) : d);

export const tcfg = () => ({
  capital: num("TRADER_CAPITAL", 3000),
  maxPositions: num("TRADER_MAX_POSITIONS", 3), // the shared risk budget (not this slot count) is the real limit
  riskPerTrade: num("TRADER_RISK_PER_TRADE", 60), // INR lost if the stop is hit (at full size)
  maxPosExposure: num("TRADER_MAX_POSITION", 6000), // INR value of one position
  leverage: num("TRADER_LEVERAGE", 4), // hard cap on total position value = capital x this (a gap-risk guard; the real limit is the risk budget below)
  totalRisk: num("TRADER_TOTAL_RISK", 60), // most INR that all open positions together can lose if every stop is hit (halved after a stop-out)
  minRiskRoom: num("TRADER_MIN_RISK_ROOM", 12), // need at least this much risk budget free to open another trade
  minPrice: num("TRADER_MIN_PRICE", 10),
  maxPrice: num("TRADER_MAX_PRICE", 1000),
  minTurnover: num("TRADER_MIN_TURNOVER", 30_000_000),
  minChg: num("TRADER_MIN_CHG", 1),
  maxChg: num("TRADER_MAX_CHG", 5), // day 1: the 7 buys already up >=5% went 1 win / 6 losses, -104 INR
  maxVwapDistPct: num("TRADER_MAX_VWAP_DIST", 2), // skip stocks stretched this far above the day's average price (day 1: both buys beyond 2% hit their stop)
  stopPct: num("TRADER_STOP_PCT", 1.0),
  targetPct: num("TRADER_TARGET_PCT", 15), // safety cap only; winners normally exit via the trailing stop
  trailStart: num("TRADER_TRAIL_START", 1.5), // start trailing below the high once up this %
  trailPct: num("TRADER_TRAIL_PCT", 1.0), // trail distance from +trailStart%
  trail4Pct: num("TRADER_TRAIL_4_PCT", 1.5), // wider trail once up 4%
  trail7Pct: num("TRADER_TRAIL_7_PCT", 2.0), // wider still once up 7%
  maxHoldMin: num("TRADER_MAX_HOLD_MIN", 40), // close a trade that has not moved after this long (frees the slot)
  killLoss: num("TRADER_KILL_LOSS", 170), // stop everything at this day loss (INR, net of costs)
  dimbMin: num("TRADER_DIMB_MIN", 0.25), // top-5 depth buy/sell imbalance needed
  momentumMinPct: 0.1, // price must be this % above its level ~3 min ago (experiments may raise it)
  minRangePct: 0, // 0 = off. Experiments: skip stocks whose last-5-min range is too small to beat charges
  pullback: process.env.TRADER_PULLBACK === "true", // buy a pullback (0.3-1.5% below the recent high) instead of a breakout near the high
  ratchet: (process.env.TRADER_RATCHET ?? "") as string, // "gain:lock,..." e.g. "0.3:0.12,0.6:0.35,1.0:0.6" = once up 0.3% the stop moves to +0.12%, etc. Empty = off
  wholeBookMax: null as number | null, // null = off. Experiments: require whole-book imbalance at/below this
  maxSpreadPct: num("TRADER_MAX_SPREAD_PCT", 0.35),
  entryFrom: 9 * 60 + num("TRADER_ENTRY_FROM_MIN", 25),
  entryTo: num("TRADER_ENTRY_TO_HOUR", 12) * 60,
  eodExit: 15 * 60 + 10,
  lockPeak: num("TRADER_LOCK_PEAK", 50), // once day profit peaked above this...
  lockFrac: num("TRADER_LOCK_FRAC", 0.6), // ...stop for the day if it falls below this fraction of the peak
  extendedChgPct: num("TRADER_EXTENDED_CHG", 5), // stocks already up this much on the day...
  extendedScale: num("TRADER_EXTENDED_SCALE", 0.5), // ...get this fraction of the normal risk (all 4 such trades lost on day 1)
  minTradeValue: num("TRADER_MIN_TRADE_VALUE", 1000), // skip leftover mini-positions that only use a slot
  maxTradesPerDay: num("TRADER_MAX_TRADES", 10),
  // "Runners" = stocks trading far above their normal volume (stocks in play). They are allowed higher up the day's
  // gain range, get more size (never above the full per-trade risk) and a looser exit so a big move can be ridden.
  runnerRvol: num("TRADER_RUNNER_RVOL", 3), // relative volume needed (0 = runner mode off)
  runnerMaxChg: num("TRADER_RUNNER_MAX_CHG", 8),
  runnerMaxVwapDist: num("TRADER_RUNNER_MAX_VWAP_DIST", 4),
  runnerRiskMult: num("TRADER_RUNNER_RISK_MULT", 2), // x the normal risk, capped at the full per-trade risk
  runnerFlowTicks: num("TRADER_RUNNER_FLOW_TICKS", 4), // same as normal trades (day 5: the looser 8-tick exit let LENSKART round-trip from +1% to zero)
  runnerFlowDimb: num("TRADER_RUNNER_FLOW_DIMB", -0.5),
  runnerTrailStart: num("TRADER_RUNNER_TRAIL_START", 1.5),
  runnerTrailPct: num("TRADER_RUNNER_TRAIL", 1),
  runnerTrail4Pct: num("TRADER_RUNNER_TRAIL_4", 1.5),
  runnerTrail7Pct: num("TRADER_RUNNER_TRAIL_7", 2),
  runnerMaxHoldMin: num("TRADER_RUNNER_MAX_HOLD_MIN", 40),
  lowRvol: num("TRADER_LOW_RVOL", 0.7), // volume clearly below normal for the time of day: ...
  lowRvolScale: num("TRADER_LOW_RVOL_SCALE", 1), // ...gets this fraction of the normal risk
  // Short side (sell first, buy back later). "off" = never, "also" = longs and shorts, "only" = shorts only (paper experiment).
  shorts: (process.env.TRADER_SHORTS ?? "off") as "off" | "also" | "only",
  shortMaxPositions: num("TRADER_SHORT_MAX", 1), // at most this many short positions at once
  shortRiskScale: num("TRADER_SHORT_SCALE", 0.5), // shorts risk this fraction of a long's risk (squeezes can be sharp)
  maxEntriesPerSymbol: 2,
  confirmTicks: 3,
  universeSec: 180,
  entryTimeoutSec: 20,
  exitTimeoutSec: 15,
  flowExit: process.env.TRADER_FLOW_EXIT !== "false", // sell early when sellers take over the order book
  flowDimb: num("TRADER_FLOW_DIMB", -0.5), // top-5 imbalance at/below this = sell-heavy (-0.5 = 75% sell side)
  flowTicks: num("TRADER_FLOW_TICKS", 4), // consecutive 5s checks (4 = 20 seconds)
  flowLossOnly: false, // experiment only: the order-flow exit applies to trades at/below the entry price; winners are left to the trailing stop
  entryReprices: 2, // raise an unfilled buy up to this many times...
  entryMaxChasePct: num("TRADER_MAX_CHASE_PCT", 0.5), // ...but never more than this % above the first price
  entryHardCancelMin: 15, // any entry still open after this long is cancelled
  breakevenPct: 1, // once up this %, the stop moves to the buy price (0 = off: only the trailing stop moves it)
  circuitExitPct: 0, // 0 = off. Sell once the price is within this % of the upper circuit (the day's maximum price)
  minCircuitRoomPct: 0, // 0 = off. Skip buys with less than this % of room left below the upper circuit
  paperLev: 4, // assumed intraday leverage for paper-mode margin accounting
  realMargin: false, // paper: ask Zerodha for the real margin of each order (many fast movers get little or no leverage)
});
export type Cfg = ReturnType<typeof tcfg>;

export type Mode = "off" | "paper" | "live";
export type Control = { mode: Mode; paused: boolean; flatten: boolean; scale: number; scaleDay?: string; resume?: boolean };

export type Pos = {
  id: string; symbol: string; live: boolean; qty: number; entry: number;
  state: "entering" | "open" | "exiting";
  stop: number; target: number; high: number; entryT: number;
  side?: "short"; weak?: number; margin?: number; entryBase?: number; entryAttempt?: number;
  runner?: boolean; convFail?: number; whyBuy?: string; feat?: Feat; entryOrderId?: string; slId?: string; exitId?: string; exitT?: number; exitReason?: string; exitAttempt?: number;
};
export type Trade = { whyBuy?: string; whySell?: string; feat?: Feat; held: number; symbol: string; live: boolean; qty: number; entry: number; exit: number; reason: string; pnl: number; fees: number; entryT: string; exitT: string };
export type State = {
  date: string; positions: Pos[]; trades: Trade[];
  stopped: string[]; entries: Record<string, number>;
  halted: Partial<Record<Mode, string>>; peak: Partial<Record<Mode, number>>;
  peakClosed?: Partial<Record<Mode, number>>; // best CLOSED-trade profit of the day (the profit lock is measured on this, not on open-trade swings)
  entryLock?: Partial<Record<Mode, string>>; // profit lock: no NEW trades, but open trades keep their stops and exits
  archived?: boolean;
  cautious?: boolean; // a stop-loss was hit today: trade at half size for the rest of the day
  badUntil?: Record<string, number>;
  unsure?: { symbol: string; side: "BUY" | "SELL"; t: number }[]; // live entry orders whose placement ended in an error/timeout: the broker may still have taken them
  cfgHash?: string; // hash of the effective settings for the day (a change while the market is open is logged)
  snapshot?: unknown;
};

export type Persist = {
  event(e: { t: string; date: string; type: string; msg: string; symbol?: string }): Promise<void>;
  trade(t: Trade & { date: string }): Promise<void>;
  orders(date: string, list: Order[]): Promise<void>;
  summary(date: string, mode: string, pnl: number, trades: number, wins: number, notes: string): Promise<void>;
};

/** Paper-only experiments. They watch what the bot does; they never place or change orders. */
export type LabHooks = {
  symbols(): string[];
  entry(e: { symbol: string; entry: number; qty: number; t: number; feat?: Feat; live: boolean }): void;
  exit(e: { symbol: string; exit: number; t: number; reason: string; pnl: number; live: boolean }): void;
  tick(q: Record<string, Quote>, nowMs: number, minutes: number): void;
};

export type Deps = {
  lab?: LabHooks;
  persist?: Persist;
  margins?(token: string): Promise<number>;
  orderMargin?(token: string, o: { symbol: string; qty: number; price: number; side?: "BUY" | "SELL" }): Promise<{ total: number; leverage: number }>;
  token(): string | null;
  now(): Date;
  dir(): string;
  universe(token: string, cfg: Cfg): Promise<string[]>;
  adv?(symbol: string): number | undefined; // 14-day average daily volume (for relative volume)
  note?(): string; // short text appended to the "Watchlist refreshed" log line
  tickOf?(symbol: string): number; // the instrument's tick size (price step)
  typicalRvol?(): number; // median relative volume of active stocks right now (the open is inflated; runners must stand out from it)
  quotes(token: string, symbols: string[]): Promise<Record<string, Quote>>;
  orders(token: string): Promise<Order[]>;
  place(token: string, p: Record<string, string | number>): Promise<string>;
  cancel(token: string, id: string): Promise<void>;
  modify(token: string, id: string, p: Record<string, string | number>): Promise<void>;
  brokerPositions?(token: string): Promise<{ tradingsymbol: string; product: string; quantity: number }[]>; // live only: net positions at the broker
};

const r2 = (x: number) => Math.round(x * 100) / 100;
const tickRound = (p: number, t = 0.05) => r2(Math.round(p / t) * t);
const tickFloor = (p: number, t = 0.05) => r2(Math.floor(p / t + 1e-9) * t);
const tickCeil = (p: number, t = 0.05) => r2(Math.ceil(p / t - 1e-9) * t);

/** Kite order timestamps are IST wall-clock strings: "2026-11-12 10:21:33". */
export const orderMs = (ts: string) => Date.parse(ts.replace(" ", "T") + "+05:30");
const LIVE_ORDER = new Set(["OPEN", "TRIGGER PENDING", "COMPLETE", "PUT ORDER REQ RECEIVED", "VALIDATION PENDING", "OPEN PENDING", "MODIFY PENDING", "MODIFY VALIDATION PENDING"]);
const OPEN_ORDER = new Set(["OPEN", "TRIGGER PENDING", "PUT ORDER REQ RECEIVED", "VALIDATION PENDING", "OPEN PENDING", "MODIFY PENDING", "MODIFY VALIDATION PENDING"]);
const MAX_CONVERT_FAILS = 3;

export { fees } from "./fees";
import { fees } from "./fees";

const controlFile = (dir: string) => path.join(dir, "trader-control.json");
export function readControl(dir: string, today: string = istParts(new Date()).date): Control {
  const def: Control = { mode: (process.env.TRADER_MODE as Mode) || "paper", paused: false, flatten: false, scale: 0.5 };
  let c: Control = def;
  try { c = { ...def, ...JSON.parse(readFileSync(controlFile(dir), "utf8")) }; } catch { /* defaults */ }
  // Safe by default: a size you pick on the page (e.g. "full") only lasts for that trading day.
  if (c.scale !== 0.5 && c.scaleDay !== today) c = { ...c, scale: 0.5 };
  return c;
}
export function writeControl(dir: string, c: Partial<Control>) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(controlFile(dir), JSON.stringify({ ...readControl(dir), ...c }));
}
export function readStatus(dir: string, date: string) {
  let state: State | null = null;
  try { state = JSON.parse(readFileSync(path.join(dir, `trader-${date}.json`), "utf8")); } catch {}
  let events: unknown[] = [];
  try {
    events = readFileSync(path.join(dir, `activity-${date}.jsonl`), "utf8").trim().split("\n").filter(Boolean).slice(-150).map((l) => JSON.parse(l)).reverse();
  } catch {}
  return { control: readControl(dir), state, events };
}

export type Feat = { chg: number; dimb: number; imb: number; spreadPct: number; vwapDistPct: number; turnoverCr: number; rvol?: number; runner?: boolean };
export function whyBuyText(f: Feat): string {
  return `Up ${f.chg}% on the day and ${f.vwapDistPct}% above the day's average price (VWAP). Top-5 order book is ${Math.round(((1 + f.dimb) / 2) * 100)}% buy-side (imbalance ${f.dimb}; whole-book ${f.imb}). Spread ${f.spreadPct}%. Price was rising over the last ~3 minutes and near its recent high. ₹${f.turnoverCr} Cr already traded, so it is liquid.${f.runner ? ` Trading ${f.rvol}x its normal volume (a "stock in play"), so it gets more size and a looser exit to ride the move.` : f.rvol !== undefined && f.rvol < 0.7 ? ` Volume is only ${f.rvol}x normal, so a smaller size.` : ""}`;
}

export function whySellText(reason: string, entry: number, exit: number, stop: number, heldMin: number, haltMsg?: string): string {
  const pct = r2(((exit - entry) / entry) * 100);
  const sign = pct >= 0 ? "+" : "";
  if (reason === "target") return `Price reached the ₹${exit} profit cap (${sign}${pct}% vs buy ₹${entry}), so we banked the windfall.`;
  if (reason.startsWith("stop (broker)"))
    return exit > entry
      ? `Trailing stop locked in a gain: the stop had been raised to ₹${stop} and the price fell back to it. Sold at ₹${exit} (${sign}${pct}%).`
      : `Stop-loss triggered at the exchange: price fell to ₹${stop}. Sold at ₹${exit} (${sign}${pct}%) to cap the loss.`;
  if (reason.startsWith("stop (software)")) return `Price fell through the stop (₹${stop}) but the broker stop had not filled, so the app sold at ₹${exit} (${sign}${pct}%).`;
  if (reason === "order-flow reversal") return `Sellers took over: the order book stayed heavily sell-side for 20+ seconds while the price slipped below its high, so we sold early at ₹${exit} (${sign}${pct}%) instead of waiting for the stop.`;
  if (reason === "time stop") return `Held ${heldMin} min without reaching the target, so it was closed at ₹${exit} (${sign}${pct}%) to free the money for better setups.`;
  if (reason === "end of day") return `Cut-off time reached: everything is closed at the end of the trading window. Sold at ₹${exit} (${sign}${pct}%).`;
  if (reason === "upper circuit") return `Price reached the day's maximum allowed price (upper circuit), so there is nothing more to gain today. Sold at ₹${exit} (${sign}${pct}%).`;
  if (reason === "risk halt") return `Risk limit reached${haltMsg ? ": " + haltMsg : ""} All positions were sold at ₹${exit} (${sign}${pct}%).`;
  if (reason === "manual square-off") return `You pressed "Square off all". Sold at ₹${exit} (${sign}${pct}%).`;
  if (reason === "mode switch") return `Trading mode was switched, so positions of the previous mode were closed at ₹${exit} (${sign}${pct}%).`;
  return `${reason}: sold at ₹${exit} (${sign}${pct}%).`;
}

export type Signal = { ok: boolean; why: string; score: number; ask: number; bid: number; askQty?: number; feat?: Feat };

const isShort = (p: { side?: string }) => p.side === "short";

/** "0.3:0.12,0.6:0.35" -> [[0.3, 0.12], [0.6, 0.35]] (gain %, locked-in %). */
function ratchetLevels(spec: string): [number, number][] {
  return spec.split(",").map((x) => x.split(":").map(Number) as [number, number]).filter((x) => x.length === 2 && x[0] > 0 && !Number.isNaN(x[1])).sort((a, b) => a[0] - b[0]);
}

export function whyShortText(f: Feat): string {
  return `SHORT: down ${Math.abs(f.chg)}% on the day and ${Math.abs(f.vwapDistPct)}% below the day's average price (VWAP). Top-5 order book is ${Math.round(((1 - f.dimb) / 2) * 100)}% sell-side (imbalance ${f.dimb}; whole-book ${f.imb}). Spread ${f.spreadPct}%. Price was falling over the last ~3 minutes and near its recent low. ₹${f.turnoverCr} Cr already traded, so it is liquid.`;
}

/** Mirror of signal() for the short side: weak stocks with sell-heavy books, falling, near their recent low. askQty = visible buy-side liquidity. */
export function shortSignal(q: Quote | undefined, hist: { t: number; p: number }[], cfg: Cfg): Signal {
  const no = (why: string): Signal => ({ ok: false, why, score: 0, ask: 0, bid: 0 });
  if (!q || !q.last_price || !q.ohlc?.close) return no("no quote");
  const last = q.last_price;
  const chg = ((last - q.ohlc.close) / q.ohlc.close) * 100;
  if (last < cfg.minPrice || last > cfg.maxPrice) return no("price range");
  if (chg > -cfg.minChg || chg < -cfg.maxChg) return no("change range");
  if (q.lower_circuit_limit && last <= q.lower_circuit_limit * 1.015) return no("near circuit");
  if (!q.average_price || last > q.average_price * 0.9995) return no("above VWAP");
  if (cfg.maxVwapDistPct > 0 && last < q.average_price * (1 - cfg.maxVwapDistPct / 100)) return no("stretched below VWAP");
  const bid = q.depth?.buy?.[0]?.price ?? 0, ask = q.depth?.sell?.[0]?.price ?? 0;
  if (!bid || !ask) return no("no depth");
  if (((ask - bid) / last) * 100 > cfg.maxSpreadPct) return no("wide spread");
  const b5 = (q.depth?.buy ?? []).reduce((a, d) => a + d.quantity, 0);
  const s5 = (q.depth?.sell ?? []).reduce((a, d) => a + d.quantity, 0);
  const dimb = b5 + s5 > 0 ? (b5 - s5) / (b5 + s5) : 0;
  if (dimb > -cfg.dimbMin) return no("book not sell-heavy");
  if (hist.length < 24) return no("warming up");
  const ref = hist[Math.max(0, hist.length - 36)].p;
  if (last > ref * (1 - cfg.momentumMinPct / 100)) return no("no falling momentum");
  const recentLow = Math.min(...hist.slice(-60).map((h) => h.p));
  if (last > recentLow * 1.002) return no("not near recent low");
  const tb = q.buy_quantity ?? 0, ts = q.sell_quantity ?? 0;
  const feat: Feat = {
    chg: r2(chg), dimb: r2(dimb), imb: r2(tb + ts > 0 ? (tb - ts) / (tb + ts) : 0),
    spreadPct: r2(((ask - bid) / last) * 100), vwapDistPct: r2(((last - q.average_price) / q.average_price) * 100),
    turnoverCr: r2(((q.volume ?? 0) * last) / 1e7),
  };
  return { ok: true, why: "ok", score: -dimb + Math.abs(chg) / 10, ask, bid, askQty: b5, feat };
}

export function signal(q: Quote | undefined, hist: { t: number; p: number }[], cfg: Cfg): Signal {
  const no = (why: string): Signal => ({ ok: false, why, score: 0, ask: 0, bid: 0 });
  if (!q || !q.last_price || !q.ohlc?.close) return no("no quote");
  const last = q.last_price;
  const chg = ((last - q.ohlc.close) / q.ohlc.close) * 100;
  if (last < cfg.minPrice || last > cfg.maxPrice) return no("price range");
  if (chg < cfg.minChg || chg > cfg.maxChg) return no("change range");
  if (q.upper_circuit_limit && last >= q.upper_circuit_limit * 0.985) return no("near circuit");
  if (cfg.minCircuitRoomPct > 0 && q.upper_circuit_limit && last > q.upper_circuit_limit * (1 - cfg.minCircuitRoomPct / 100)) return no("near circuit");
  if (!q.average_price || last < q.average_price * 1.0005) return no("below VWAP");
  if (cfg.maxVwapDistPct > 0 && last > q.average_price * (1 + cfg.maxVwapDistPct / 100)) return no("stretched above VWAP");
  const bid = q.depth?.buy?.[0]?.price ?? 0, ask = q.depth?.sell?.[0]?.price ?? 0;
  if (!bid || !ask) return no("no depth");
  if (((ask - bid) / last) * 100 > cfg.maxSpreadPct) return no("wide spread");
  const b5 = (q.depth?.buy ?? []).reduce((a, d) => a + d.quantity, 0);
  const s5 = (q.depth?.sell ?? []).reduce((a, d) => a + d.quantity, 0);
  const dimb = b5 + s5 > 0 ? (b5 - s5) / (b5 + s5) : 0;
  if (dimb < cfg.dimbMin) return no("book not buy-heavy");
  if (hist.length < 24) return no("warming up");
  const ref = hist[Math.max(0, hist.length - 36)].p;
  const recent = hist.slice(-60).map((h) => h.p);
  const recentHigh = Math.max(...recent);
  if (cfg.pullback) {
    if (last > recentHigh * 0.997 || last < recentHigh * 0.985) return no("not on a pullback");
  } else if (last < ref * (1 + cfg.momentumMinPct / 100)) return no("no rising momentum");
  if (cfg.minRangePct > 0 && ((recentHigh - Math.min(...recent)) / Math.min(...recent)) * 100 < cfg.minRangePct) return no("too quiet to beat charges");
  if (!cfg.pullback && last < recentHigh * 0.998) return no("not near recent high");
  const tb = q.buy_quantity ?? 0, ts = q.sell_quantity ?? 0;
  if (cfg.wholeBookMax !== null && (tb + ts > 0 ? (tb - ts) / (tb + ts) : 0) > cfg.wholeBookMax) return no("whole book not sell-heavy");
  const feat: Feat = {
    chg: r2(chg), dimb: r2(dimb), imb: r2(tb + ts > 0 ? (tb - ts) / (tb + ts) : 0),
    spreadPct: r2(((ask - bid) / last) * 100), vwapDistPct: r2(((last - q.average_price) / q.average_price) * 100),
    turnoverCr: r2(((q.volume ?? 0) * last) / 1e7),
  };
  return { ok: true, why: "ok", score: dimb + chg / 10, ask, bid, askQty: s5, feat };
}

const WHY_TEXT: Record<string, string> = {
  "not on a pullback": "not on a small pullback from its recent high",
  "above VWAP": "above the day's average price (not a short)",
  "stretched below VWAP": "already far below the day's average price",
  "book not sell-heavy": "order book not sell-heavy enough (short side)",
  "no falling momentum": "price not falling (short side)",
  "not near recent low": "not near its recent low (short side)",
  "below VWAP": "below the day's average price",
  "stretched above VWAP": "too far above the day's average price (chasing)",
  "book not buy-heavy": "order book not buy-heavy enough",
  "no rising momentum": "price not rising",
  "not near recent high": "not near its recent high",
  "wide spread": "spread too wide",
  "warming up": "still collecting price history",
  "change range": "day's gain outside the allowed range",
  "near circuit": "too close to its price limit",
  "price range": "price outside the allowed range",
  "no depth": "no order-book data",
  "no quote": "no price data",
  "too quiet to beat charges": "too quiet to beat charges",
  "whole book not sell-heavy": "whole book not sell-heavy",
};

/** One short sentence explaining why no buy was made on the latest check. */
export function explainIdle(counts: Record<string, number>, checked: number, confirming: number, blocked: number): string {
  const parts = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, n]) => `${n} ${WHY_TEXT[k] ?? k}`);
  if (confirming) parts.unshift(`${confirming} passing, waiting for confirmation`);
  if (blocked) parts.push(`${blocked} already traded today`);
  return `checked ${checked}: ${parts.join(", ") || "none qualified"}`;
}

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export class Trader {
  private st!: State;
  private watch: string[] = [];
  private hist = new Map<string, { t: number; p: number }[]>();
  private confirm = new Map<string, number>();
  private lastUniverse = 0;
  private lastBeat = 0;
  private lastWait = 0;
  private kiteFree: number | null = null;
  private lastMargin = 0;
  private why = "";
  private d: Deps;
  private cfgFn: () => Cfg;
  constructor(d: Deps, cfgFn: () => Cfg = tcfg) { this.d = d; this.cfgFn = cfgFn; }

  private file(n: string) { return path.join(this.d.dir(), n); }
  log(type: string, msg: string, symbol?: string) {
    mkdirSync(this.d.dir(), { recursive: true });
    const date = istParts(this.d.now()).date;
    const t = this.d.now().toISOString();
    appendFileSync(this.file(`activity-${date}.jsonl`), JSON.stringify({ t, type, msg, symbol }) + "\n");
    this.d.persist?.event({ t, date, type, msg, symbol }).catch((e) => console.error("db event:", (e as Error).message));
  }
  private load(date: string): State {
    try { return JSON.parse(readFileSync(this.file(`trader-${date}.json`), "utf8")); } catch {
      return { date, positions: [], trades: [], stopped: [], entries: {}, halted: {}, peak: {} };
    }
  }
  private save() { mkdirSync(this.d.dir(), { recursive: true }); writeFileSync(this.file(`trader-${this.st.date}.json`), JSON.stringify(this.st)); }

  /** Our own ledger: starting capital + realised P&L - margin tied up in open/pending positions. */
  private budget(live: boolean, cfg: Cfg) {
    const realized = this.st.trades.filter((t) => t.live === live).reduce((a, t) => a + t.pnl, 0);
    const inUse = this.st.positions.filter((p) => p.live === live).reduce((a, p) => a + (p.margin ?? (p.entry * p.qty) / cfg.paperLev), 0);
    const equity = cfg.capital + realized;
    return { capital: cfg.capital, equity: r2(equity), inUse: r2(inUse), free: r2(Math.max(0, equity - inUse)) };
  }

  private pnl(q: Record<string, Quote>, live: boolean) {
    const realized = this.st.trades.filter((t) => t.live === live).reduce((a, t) => a + t.pnl, 0);
    let unreal = 0;
    for (const p of this.st.positions) {
      if (p.live !== live || p.state === "entering") continue;
      const last = q[`NSE:${p.symbol}`]?.last_price ?? p.entry;
      unreal += isShort(p) ? (p.entry - last) * p.qty - fees(last * p.qty, p.entry * p.qty) : (last - p.entry) * p.qty - fees(p.entry * p.qty, last * p.qty);
    }
    return { realized: r2(realized), unrealized: r2(unreal), day: r2(realized + unreal) };
  }

  private closeTrade(p: Pos, exitRaw: number, reason: string, partial = false) {
    const exit = r2(exitRaw);
    const gross = isShort(p) ? (p.entry - exit) * p.qty : (exit - p.entry) * p.qty;
    const fee = isShort(p) ? fees(exit * p.qty, p.entry * p.qty) : fees(p.entry * p.qty, exit * p.qty);
    const heldMin = Math.round((this.d.now().getTime() - p.entryT) / 60000);
    const t: Trade = { whyBuy: p.whyBuy, whySell: whySellText(reason, p.entry, exit, p.stop, heldMin, this.st.halted[p.live ? "live" : "paper"]), feat: p.feat, held: Math.round((this.d.now().getTime() - p.entryT) / 60000), symbol: p.symbol, live: p.live, qty: p.qty, entry: p.entry, exit, reason, pnl: r2(gross - fee), fees: r2(fee), entryT: new Date(p.entryT).toISOString(), exitT: this.d.now().toISOString() };
    this.st.trades.push(t);
    try { if (!isShort(p)) this.d.lab?.exit({ symbol: p.symbol, exit, t: this.d.now().getTime(), reason, pnl: t.pnl, live: p.live }); } catch (e) { console.error("lab exit:", (e as Error).message); }
    this.d.persist?.trade({ ...t, date: istParts(this.d.now()).date }).catch((e) => console.error("db trade:", (e as Error).message));
    if (!partial) this.st.positions = this.st.positions.filter((x) => x !== p);
    if (reason.startsWith("stop")) {
      this.st.stopped.push(p.symbol);
      // Only a stop that actually lost money counts. A trailing stop that sold at or above the buy price is not a loss.
      if (!this.st.cautious && (isShort(p) ? exit > p.entry * 1.002 : exit < p.entry * 0.998)) { this.st.cautious = true; this.log("risk", "A stop-loss was hit: new trades use half size for the rest of the day."); }
    }
    this.log("exit", `${p.live ? "LIVE" : "paper"} ${isShort(p) ? "COVER (buy back)" : "SELL"} ${p.qty} ${p.symbol} @ ${exit} · net ₹${t.pnl} — ${t.whySell}`, p.symbol);
  }

  /**
   * Special one-off session (e.g. Diwali Muhurat, a Sunday afternoon). TRADER_SPECIAL_SESSION="2026-11-08,14:20,15:30,14:25,15:00,15:10"
   * = date, market open, market close, first entry, last entry, flat-by (IST). On that date the weekend filter and the normal hours are replaced.
   * Orders are PAPER ONLY unless TRADER_SPECIAL_LIVE=true.
   */
  private special(date: string) {
    const raw = process.env.TRADER_SPECIAL_SESSION; if (!raw) return null;
    const [d, ...hm] = raw.split(",").map((x) => x.trim());
    if (d !== date || hm.length < 5) return null;
    const m = hm.map((x) => { const [h, mi] = x.split(":").map(Number); return h * 60 + mi; });
    return { open: m[0], close: m[1], entryFrom: m[2], entryTo: m[3], eod: m[4] };
  }

  async tick() {
    const cfg0 = this.cfgFn();
    const now = this.d.now();
    const t = istParts(now);
    const sp = this.special(t.date);
    const cfg = sp ? { ...cfg0, entryFrom: sp.entryFrom, entryTo: sp.entryTo, eodExit: sp.eod } : cfg0;
    if (!this.st || this.st.date !== t.date) {
      this.st = this.load(t.date); this.watch = []; this.hist.clear(); this.confirm.clear(); this.lastUniverse = 0;
    }
    if (sp ? (t.minutes < sp.open || t.minutes > sp.close) : (t.weekday === "Sat" || t.weekday === "Sun" || t.minutes < 9 * 60 + 15 || t.minutes > 15 * 60 + 30)) {
      await this.afterClose(t);
      return;
    }
    const token = this.d.token();
    if (!token) {
      if (now.getTime() - this.lastWait > 600_000) { this.lastWait = now.getTime(); this.log("warn", "Waiting for Zerodha login (no valid token). Open the site and log in."); void notifyOnce(`login-${t.date}`, "Trading bot needs login", "No valid Zerodha token. Open the site and log in, or the bot records nothing today."); }
      return;
    }
    // Rule freeze: log a hash of the effective settings once per day, and warn if it changes while the market is open.
    const hash = createHash("sha256").update(JSON.stringify(Object.entries(cfg).sort(([a], [b]) => a.localeCompare(b)))).digest("hex").slice(0, 10);
    if (this.st.cfgHash !== hash) {
      if (this.st.cfgHash) this.log("warn", `SETTINGS CHANGED during the trading day (config ${this.st.cfgHash} -> ${hash}). Results before and after this point are not comparable.`);
      else this.log("info", `Settings fingerprint for today: ${hash}`);
      this.st.cfgHash = hash;
    }
    const ctl = readControl(this.d.dir(), t.date);
    if (sp && ctl.mode === "live" && process.env.TRADER_SPECIAL_LIVE !== "true") ctl.mode = "paper"; // special sessions are paper-only unless explicitly enabled
    const live = ctl.mode === "live";

    if (live && this.d.margins && now.getTime() - this.lastMargin > 30_000) {
      this.lastMargin = now.getTime();
      try { this.kiteFree = await this.d.margins(token); } catch (e) { this.log("warn", `balance check failed: ${(e as Error).message}`); }
    }

    // Positions from the other mode are closed when the mode is switched.
    const foreign = this.st.positions.filter((p) => p.live !== live && p.state === "open");

    if (ctl.mode !== "off" && now.getTime() - this.lastUniverse > cfg.universeSec * 1000) {
      let fetched = false;
      try { this.watch = await this.d.universe(token, cfg); fetched = true; this.log("info", `Watchlist refreshed: ${this.watch.length} candidates${this.d.note?.() ? " · " + this.d.note!() : ""}`); }
      catch (e) { this.log("error", `universe: ${(e as Error).message}`); }
      // An empty (but successful) list is retried after 15s instead of waiting a full refresh period.
      this.lastUniverse = now.getTime() - (fetched && this.watch.length === 0 ? (cfg.universeSec - 15) * 1000 : 0);
    }
    let labSyms: string[] = [];
    try { labSyms = this.d.lab?.symbols() ?? []; } catch { /* experiments must never affect trading */ }
    const symbols = [...new Set([...this.watch, ...this.st.positions.map((p) => p.symbol), ...labSyms])];
    if (!symbols.length) { this.save(); return; }
    const q = await this.d.quotes(token, symbols);
    for (const s of this.watch) {
      const v = q[`NSE:${s}`]; if (!v?.last_price) continue;
      const h = this.hist.get(s) ?? []; h.push({ t: now.getTime(), p: v.last_price });
      if (h.length > 150) h.shift(); this.hist.set(s, h);
    }
    try { this.d.lab?.tick(q, now.getTime(), t.minutes); } catch (e) { console.error("lab tick:", (e as Error).message); }
    const orders = this.st.positions.some((p) => p.live) ? await this.d.orders(token) : [];
    await this.sync(token, q, orders, cfg);
    if (live) { try { await this.reconcile(token, cfg, orders, false, q); } catch (e) { this.log("warn", `reconcile: ${(e as Error).message}`); } }

    // Risk state for the current mode.
    const pl = this.pnl(q, live);
    if (ctl.resume) {
      // Manual restart after a risk stop: clear it and re-base the profit lock on where the day stands now.
      const had = this.st.halted[ctl.mode] ?? this.st.entryLock?.[ctl.mode];
      delete this.st.halted[ctl.mode]; if (this.st.entryLock) delete this.st.entryLock[ctl.mode];
      this.st.peak[ctl.mode] = pl.day; (this.st.peakClosed ??= {})[ctl.mode] = pl.realized;
      writeControl(this.d.dir(), { resume: false });
      this.log("risk", `Trading resumed by you${had ? ` (it had been stopped: ${had})` : ""}. Profit lock re-based at ₹${pl.realized} closed profit.`);
    }
    const peak = Math.max(this.st.peak[ctl.mode] ?? 0, pl.day);
    this.st.peak[ctl.mode] = peak;
    if (!this.st.halted[ctl.mode]) {
      if (pl.day <= -cfg.killLoss) this.halt(ctl.mode, `Loss limit hit (₹${pl.day}). Squaring off and stopping for the day.`);
    }
    // Profit lock: after a good peak, a fall to 60% of it means no NEW trades today. Open trades are NOT force-sold: they keep their
    // stops and exit rules (selling a good trade on a small dip just ends the day early).
    // It is measured on CLOSED trades only: an open trade swinging by half a percent is normal and is already handled by its stop.
    const peakClosed = Math.max((this.st.peakClosed ??= {})[ctl.mode] ?? 0, pl.realized);
    this.st.peakClosed[ctl.mode] = peakClosed;
    const entryLock = (this.st.entryLock ??= {});
    if (!this.st.halted[ctl.mode] && !entryLock[ctl.mode] && peakClosed >= cfg.lockPeak && pl.realized <= peakClosed * cfg.lockFrac) {
      entryLock[ctl.mode] = `Profit lock: profit from closed trades fell from ₹${peakClosed} to ₹${pl.realized}. No new trades today; open trades keep their stops.`;
      this.log("risk", entryLock[ctl.mode]!);
    }
    const halted = this.st.halted[ctl.mode];
    const locked = entryLock[ctl.mode];

    // Exits.
    const eod = t.minutes >= cfg.eodExit;
    for (const p of [...this.st.positions]) {
      try {
      if (p.state !== "open") continue;
      const last = q[`NSE:${p.symbol}`]?.last_price; if (!last) continue;
      const qq = q[`NSE:${p.symbol}`];
      const fb = (qq?.depth?.buy ?? []).reduce((a, d) => a + d.quantity, 0), fs = (qq?.depth?.sell ?? []).reduce((a, d) => a + d.quantity, 0);
      const fdimb = fb + fs > 0 ? (fb - fs) / (fb + fs) : 0;
      const pc = this.posCfg(p, cfg);
      const sh = isShort(p);
      p.weak = (sh ? fdimb >= -pc.flowDimb : fdimb <= pc.flowDimb) ? (p.weak ?? 0) + 1 : 0;
      let reason = "";
      if (foreign.includes(p)) reason = "mode switch";
      else if (ctl.flatten) reason = "manual square-off";
      else if (halted) reason = "risk halt";
      else if (eod) reason = "end of day";
      else if (sh ? last <= p.target : last >= p.target) reason = "target";
      else if (!sh && cfg.circuitExitPct > 0 && qq?.upper_circuit_limit && last >= qq.upper_circuit_limit * (1 - cfg.circuitExitPct / 100)) reason = "upper circuit";
      else if (sh ? last >= p.stop * 1.003 : last <= p.stop * 0.997) reason = "stop (software)";
      else if (cfg.flowExit && (p.weak ?? 0) >= pc.flowTicks && now.getTime() - p.entryT >= 60_000 && (sh ? last >= p.high * 1.003 : last <= p.high * 0.997) && (!cfg.flowLossOnly || (sh ? last >= p.entry : last <= p.entry))) reason = "order-flow reversal";
      else if ((now.getTime() - p.entryT) / 60000 >= pc.maxHoldMin && (sh ? last > p.entry * 0.997 : last < p.entry * 1.003)) reason = "time stop";
      if (reason) { await this.beginExit(token, p, reason, q); continue; }
      await this.trail(token, p, last, pc);
      } catch (e) { this.log("error", `${p.symbol}: ${(e as Error).message} (other positions unaffected)`, p.symbol); }
    }
    if (ctl.flatten) { writeControl(this.d.dir(), { flatten: false, paused: true }); this.log("risk", "Manual square-off requested: closing all and pausing entries."); }

    // Entries.
    const canEnter = !halted && !locked && !ctl.paused && !ctl.flatten && ctl.mode !== "off" && t.minutes >= cfg.entryFrom && t.minutes <= cfg.entryTo;
    if (canEnter) await this.entries(token, q, ctl, cfg, pl.day);
    else if (halted) this.why = "stopped for the day by the risk limit";
    else if (locked) this.why = "profit lock: no new trades today, open trades keep their stops";
    else if (ctl.paused) this.why = "entries are paused";
    else if (ctl.mode === "off") this.why = "mode is off";
    else if (t.minutes < cfg.entryFrom) this.why = `waiting for the entry window to open at ${hhmm(cfg.entryFrom)}`;
    else if (t.minutes > cfg.entryTo) this.why = `entry window closed at ${hhmm(cfg.entryTo)}`;

    if (now.getTime() - this.lastBeat > 300_000) {
      this.lastBeat = now.getTime();
      this.log("info", `alive · ${ctl.mode}${ctl.paused ? " (paused)" : ""} · watching ${this.watch.length} · open ${this.st.positions.length} · day P&L ₹${pl.day}${this.why ? ` · no buy: ${this.why}` : ""}`);
    }
    const last: Record<string, number> = {};
    for (const p of this.st.positions) last[p.symbol] = q[`NSE:${p.symbol}`]?.last_price ?? p.entry;
    const flow: Record<string, { buyPct: number }> = {};
    for (const p of this.st.positions) {
      const dq = q[`NSE:${p.symbol}`]?.depth;
      const b = (dq?.buy ?? []).reduce((a, d) => a + d.quantity, 0), sl = (dq?.sell ?? []).reduce((a, d) => a + d.quantity, 0);
      if (b + sl > 0) flow[p.symbol] = { buyPct: Math.round((b / (b + sl)) * 100) };
    }
    this.st.snapshot = { cautious: !!this.st.cautious, why: this.why, flow, t: now.toISOString(), mode: ctl.mode, paused: ctl.paused, pnl: { ...this.pnl(q, live), peak: r2(peak) }, halted: halted ?? locked, last, watching: this.watch.length, killLoss: cfg.killLoss, budget: { ...this.budget(live, cfg), brokerFree: this.kiteFree } };
    this.save();
  }

  private lastRecon = 0;
  /**
   * Compare our records with the broker (live only). Catches: an entry order that timed out but was accepted, positions at
   * the broker that we do not know about, and positions we think are open but the broker says are flat.
   * Unknown broker positions halt new live entries (they need a human); everything else is repaired automatically.
   */
  private untrackedSeen = new Map<string, number>();
  private flatSeen = new Map<string, number>();
  async reconcile(token: string, cfg: Cfg, orders: Order[], force = false, q: Record<string, Quote> = {}) {
    if (!this.d.brokerPositions) return;
    const now = this.d.now().getTime();
    const unsure = this.st.unsure ?? [];
    const mine = this.st.positions.filter((p) => p.live);
    if (!force && !unsure.length && !mine.length && now - this.lastRecon < 120_000) return;
    if (!force && now - this.lastRecon < 60_000 && !unsure.length) return;
    this.lastRecon = now;
    if (!orders.length) orders = await this.d.orders(token);
    const tracked = new Set(this.st.positions.flatMap((p) => [p.entryOrderId, p.slId, p.exitId].filter(Boolean) as string[]));

    for (const u of [...unsure]) {
      const found = orders.filter((o) => o.tradingsymbol === u.symbol && o.tag === "atrader" && o.transaction_type === u.side && !tracked.has(o.order_id) && orderMs(o.order_timestamp) >= u.t - 60_000);
      if (!found.length) { if (now - u.t > 30_000) this.st.unsure = (this.st.unsure ?? []).filter((x) => x !== u); continue; }
      let cancelFailed = false;
      for (const o of found) {
        if (OPEN_ORDER.has(o.status)) {
          try { await this.d.cancel(token, o.order_id); this.log("warn", `Cancelled an untracked ${u.side} order for ${u.symbol} found at the broker after a placement error`, u.symbol); } catch (e) { cancelFailed = true; this.log("error", `Could not cancel untracked order ${o.order_id}: ${(e as Error).message}`, u.symbol); }
        }
        if (o.filled_quantity > 0) {
          const short = u.side === "SELL";
          const pos: Pos = { id: `${u.symbol}-${now}`, symbol: u.symbol, live: true, qty: o.filled_quantity, side: short ? "short" : undefined, entry: o.average_price, entryBase: o.average_price, state: "entering", stop: 0, target: 0, high: o.average_price, entryT: now, whyBuy: "Recovered after a placement timeout: the broker had filled this order." };
          this.st.positions.push(pos);
          this.log("warn", `Adopted a filled ${u.side} order for ${u.symbol} (${o.filled_quantity} @ ${o.average_price}) that timed out when sent; placing its stop now`, u.symbol);
          await this.becomeOpen(token, pos, o.average_price, o.filled_quantity, cfg);
        }
      }
      if (!cancelFailed) this.st.unsure = (this.st.unsure ?? []).filter((x) => x !== u); // keep the marker and retry if a cancel failed
    }

    let bp: { tradingsymbol: string; product: string; quantity: number }[];
    try { bp = (await this.d.brokerPositions(token)).filter((x) => x.product === "MIS" && x.quantity !== 0); }
    catch (e) { this.log("warn", `Reconcile skipped: could not read broker positions (${(e as Error).message})`); return; }
    const known = new Set(this.st.positions.filter((p) => p.live).map((p) => p.symbol));
    // A one-off mismatch can be the broker's positions list lagging a fill, so act only on the SECOND consecutive sighting.
    const seenNow = new Set<string>();
    for (const b of bp) {
      if (known.has(b.tradingsymbol)) continue;
      seenNow.add(b.tradingsymbol);
      const n = (this.untrackedSeen.get(b.tradingsymbol) ?? 0) + 1;
      this.untrackedSeen.set(b.tradingsymbol, n);
      if (n >= 2) {
        const el = (this.st.entryLock ??= {});
        if (!el.live) {
          this.log("error", `UNTRACKED position at the broker: ${b.tradingsymbol} qty ${b.quantity}. New live entries are stopped (our own positions keep their stops); close it by hand (Zerodha squares MIS off at 15:20).`, b.tradingsymbol);
          el.live = `Untracked broker position ${b.tradingsymbol} (${b.quantity}). No new live entries until you check it.`;
        }
      }
    }
    for (const k of [...this.untrackedSeen.keys()]) if (!seenNow.has(k)) this.untrackedSeen.delete(k);

    const atBroker = new Set(bp.map((b) => b.tradingsymbol));
    const flatNow = new Set<string>();
    for (const p of [...this.st.positions]) {
      if (!p.live || p.state !== "open" || now - p.entryT < 120_000 || atBroker.has(p.symbol)) continue;
      flatNow.add(p.id);
      const n = (this.flatSeen.get(p.id) ?? 0) + 1;
      this.flatSeen.set(p.id, n);
      if (n < 2) continue;
      this.log("warn", `${p.symbol}: we think it is open but the broker shows it flat; cancelling its orders and recording it as closed`, p.symbol);
      // Never leave a resting stop/exit behind: if it fired later it would open a position in the opposite direction.
      for (const id of [p.slId, p.exitId]) if (id) { try { await this.d.cancel(token, id); } catch (e) { this.log("warn", `Could not cancel ${id} for ${p.symbol}: ${(e as Error).message}`, p.symbol); } }
      const ord = orders.find((o) => (o.order_id === p.slId || o.order_id === p.exitId) && o.status === "COMPLETE");
      this.closeTrade(p, ord?.average_price ?? q[`NSE:${p.symbol}`]?.last_price ?? p.entry, "reconciled (flat at broker)");
    }
    for (const k of [...this.flatSeen.keys()]) if (!flatNow.has(k)) this.flatSeen.delete(k);
  }

  /** After the close: save the day's full order list and a summary to the database, once. */
  private async afterClose(t: { date: string; minutes: number; weekday: string }) {
    if (!this.d.persist || this.st.archived) return;
    if (t.weekday === "Sat" || t.weekday === "Sun" || t.minutes < 15 * 60 + 32 || t.minutes > 20 * 60) return;
    const token = this.d.token();
    if (!token) return;
    try {
      await this.d.persist.orders(t.date, await this.d.orders(token));
      for (const m of ["paper", "live"] as const) {
        const tr = this.st.trades.filter((x) => x.live === (m === "live"));
        if (!tr.length && !this.st.halted[m] && !this.st.entryLock?.[m]) continue;
        const pnl = r2(tr.reduce((a, x) => a + x.pnl, 0));
        await this.d.persist.summary(t.date, m, pnl, tr.length, tr.filter((x) => x.pnl > 0).length, this.st.halted[m] ?? this.st.entryLock?.[m] ?? "");
      }
      this.st.archived = true;
      this.log("info", "Day archived to the database (orders, trades, summary).");
      this.save();
    } catch (e) { this.log("warn", `archive failed: ${(e as Error).message}`); }
  }

  private halt(mode: Mode, msg: string) { this.st.halted[mode] = msg; this.log("risk", msg); }

  private async sync(token: string, q: Record<string, Quote>, orders: Order[], cfg: Cfg) {
    const now = this.d.now().getTime();
    const byId = new Map(orders.map((o) => [o.order_id, o]));
    for (const p of [...this.st.positions]) {
      if (!p.live) continue;
      try { // one position failing must never stop the others being managed
        if (p.state === "entering") await this.syncEntering(token, p, byId, q, cfg, now);
        else if (p.state === "open" && p.slId) {
          const o = byId.get(p.slId);
          if (o?.status === "COMPLETE") this.closeTrade(p, o.average_price, "stop (broker)");
          else if (o && (o.status === "CANCELLED" || o.status === "REJECTED")) { p.slId = undefined; this.log("warn", `Stop order for ${p.symbol} was ${o.status.toLowerCase()}; software stop is active`, p.symbol); }
        } else if (p.state === "exiting") {
          const o = p.exitId ? byId.get(p.exitId) : undefined;
          if (o?.status === "COMPLETE") this.closeTrade(p, o.average_price, p.exitReason ?? "exit");
          else if (o && (o.status === "CANCELLED" || o.status === "REJECTED") && o.filled_quantity >= p.qty) this.closeTrade(p, o.average_price, p.exitReason ?? "exit");
          else if (o && (o.status === "CANCELLED" || o.status === "REJECTED") && o.filled_quantity > 0) {
            // Part of the exit filled before it was cancelled: book that part now and only send the remainder (never the full size again).
            this.closeTrade({ ...p, qty: o.filled_quantity }, o.average_price, p.exitReason ?? "exit", true);
            p.qty -= o.filled_quantity; p.exitId = undefined;
            this.log("warn", `Exit for ${p.symbol} filled ${o.filled_quantity}; sending the remaining ${p.qty}`, p.symbol);
            await this.placeExit(token, p, q, orders);
          }
          else if (!o || o.status === "CANCELLED" || o.status === "REJECTED") await this.placeExit(token, p, q, orders);
          else if (now - (p.exitT ?? now) > cfg.exitTimeoutSec * 1000) await this.repriceExit(token, p, q);
        }
      } catch (e) { this.log("error", `${p.symbol}: ${(e as Error).message} (other positions unaffected)`, p.symbol); }
    }
  }

  /** Unfilled buy: raise the bid a little (up to a cap) a couple of times, then cancel. Never wait more than 15 min. */
  private async syncEntering(token: string, p: Pos, byId: Map<string, Order>, q: Record<string, Quote>, cfg: Cfg, now: number) {
    const o = byId.get(p.entryOrderId!);
    const age = now - p.entryT;
    if (!o) { if (age > 60_000) this.st.positions = this.st.positions.filter((x) => x !== p); return; }
    if (o.status === "COMPLETE" || ((o.status === "CANCELLED" || o.status === "REJECTED") && o.filled_quantity > 0)) {
      await this.becomeOpen(token, p, r2(o.average_price), o.filled_quantity, cfg);
      return;
    }
    if (o.status === "CANCELLED" || o.status === "REJECTED") {
      this.st.positions = this.st.positions.filter((x) => x !== p);
      this.log("warn", `Buy for ${p.symbol} was ${o.status.toLowerCase()}${o.status_message ? ": " + o.status_message : ""}. Money released; other trades unaffected.`, p.symbol);
      return;
    }
    const cancel = async (why: string) => {
      try { await this.d.cancel(token, p.entryOrderId!); this.log("info", `Cancelled buy for ${p.symbol}: ${why}`, p.symbol); }
      catch (e) { this.log("warn", `cancel buy ${p.symbol}: ${(e as Error).message}`, p.symbol); }
    };
    if (age > cfg.entryHardCancelMin * 60_000) { await cancel(`not filled in ${cfg.entryHardCancelMin} min`); return; }
    const attempt = p.entryAttempt ?? 0;
    if (age <= cfg.entryTimeoutSec * 1000 * (attempt + 1)) return;
    if (attempt >= cfg.entryReprices) { await cancel("not filled after raising the bid"); return; }
    if (isShort(p)) {
      const bidNow = q[`NSE:${p.symbol}`]?.depth?.buy?.[0]?.price;
      const nps = bidNow ? tickFloor(bidNow, this.tk(p.symbol)) : 0;
      if (!nps || nps < (p.entryBase ?? p.entry) * (1 - cfg.entryMaxChasePct / 100)) { await cancel("price ran away from our limit"); return; }
      p.entryAttempt = attempt + 1;
      if (nps < p.entry) {
        await this.d.modify(token, p.entryOrderId!, { order_type: "LIMIT", price: nps, quantity: p.qty });
        this.log("info", `Lowered short offer for ${p.symbol} from ₹${p.entry} to ₹${nps} (try ${attempt + 1})`, p.symbol);
        p.entry = nps;
      }
      return;
    }
    const ask = q[`NSE:${p.symbol}`]?.depth?.sell?.[0]?.price;
    const np = ask ? tickCeil(ask, this.tk(p.symbol)) : 0;
    if (!np || np > (p.entryBase ?? p.entry) * (1 + cfg.entryMaxChasePct / 100)) { await cancel("price ran away from our limit"); return; }
    p.entryAttempt = attempt + 1;
    if (np > p.entry) {
      await this.d.modify(token, p.entryOrderId!, { order_type: "LIMIT", price: np, quantity: p.qty });
      this.log("info", `Raised buy for ${p.symbol} from ₹${p.entry} to ₹${np} (try ${attempt + 1})`, p.symbol);
      p.entry = np;
    }
  }

  private async becomeOpen(token: string, p: Pos, entry: number, qty: number, cfg: Cfg) {
    p.entry = r2(entry); entry = p.entry; p.qty = qty; p.state = "open"; p.entryT = this.d.now().getTime();
    const sh = isShort(p);
    p.stop = sh ? tickCeil(entry * (1 + cfg.stopPct / 100), this.tk(p.symbol)) : tickFloor(entry * (1 - cfg.stopPct / 100), this.tk(p.symbol));
    p.target = sh ? tickRound(entry * (1 - cfg.targetPct / 100), this.tk(p.symbol)) : tickRound(entry * (1 + cfg.targetPct / 100), this.tk(p.symbol));
    p.high = entry; // for a short this tracks the LOWEST price reached
    this.log("entry", `${p.live ? "LIVE" : "paper"} ${sh ? "SHORT (sell first)" : "BUY"} ${qty} ${p.symbol} @ ${entry} · stop ${p.stop} — ${p.whyBuy ?? ""}`, p.symbol);
    try { if (!sh) this.d.lab?.entry({ symbol: p.symbol, entry, qty, t: p.entryT, feat: p.feat, live: p.live }); } catch (e) { console.error("lab entry:", (e as Error).message); }
    if (p.live && sh) {
      try {
        p.slId = await this.d.place(token, { exchange: "NSE", tradingsymbol: p.symbol, transaction_type: "BUY", order_type: "SL", product: "MIS", validity: "DAY", quantity: qty, trigger_price: p.stop, price: tickCeil(p.stop * 1.007, this.tk(p.symbol)), tag: "atrader" });
      } catch (e) { this.log("error", `Could not place stop for ${p.symbol}: ${(e as Error).message}. Software stop active.`, p.symbol); }
    } else if (p.live) {
      try {
        p.slId = await this.d.place(token, { exchange: "NSE", tradingsymbol: p.symbol, transaction_type: "SELL", order_type: "SL", product: "MIS", validity: "DAY", quantity: qty, trigger_price: p.stop, price: tickFloor(p.stop * 0.993, this.tk(p.symbol)), tag: "atrader" });
      } catch (e) { this.log("error", `Could not place stop for ${p.symbol}: ${(e as Error).message}. Software stop active.`, p.symbol); }
    }
  }

  /** Runners get a looser exit (wider trail, slower order-flow exit, longer hold) so a big move can be ridden. */
  private tk(symbol: string): number { return this.d.tickOf?.(symbol) ?? 0.05; }

  private posCfg(p: Pos, cfg: Cfg): Cfg {
    return p.runner ? { ...cfg, flowTicks: cfg.runnerFlowTicks, flowDimb: cfg.runnerFlowDimb, maxHoldMin: cfg.runnerMaxHoldMin, trailStart: cfg.runnerTrailStart, trailPct: cfg.runnerTrailPct, trail4Pct: cfg.runnerTrail4Pct, trail7Pct: cfg.runnerTrail7Pct } : cfg;
  }

  private async trail(token: string, p: Pos, last: number, cfg: Cfg) {
    if (isShort(p)) {
      p.high = Math.min(p.high, last); // lowest price so far
      let ratchetStopS = Infinity;
      for (const [lvl, lock] of ratchetLevels(cfg.ratchet)) if (p.high <= p.entry * (1 - lvl / 100)) ratchetStopS = Math.min(ratchetStopS, p.entry * (1 - lock / 100));
      if (p.high > p.entry * 0.99 && ratchetStopS === Infinity) return;
      const dist = p.high <= p.entry * 0.93 ? cfg.trail7Pct : p.high <= p.entry * 0.96 ? cfg.trail4Pct : cfg.trailPct;
      const trailing = p.high <= p.entry * (1 - cfg.trailStart / 100) ? p.high * (1 + dist / 100) : Infinity;
      const ns = tickCeil(Math.min(p.high <= p.entry * 0.99 ? p.entry * 0.999 : Infinity, trailing, ratchetStopS), this.tk(p.symbol));
      if (ns > p.stop * 0.999) return;
      if (p.live && p.slId) {
        try { await this.d.modify(token, p.slId, { order_type: "SL", trigger_price: ns, price: tickCeil(ns * 1.007, this.tk(p.symbol)), quantity: p.qty }); }
        catch (e) { this.log("warn", `Could not lower stop for ${p.symbol}: ${(e as Error).message}`, p.symbol); return; }
      }
      this.log("info", `Trailing stop ${p.symbol} (short): ${p.stop} -> ${ns}`, p.symbol);
      p.stop = ns;
      return;
    }
    p.high = Math.max(p.high, last);
    // Gain-locking ratchet: once the trade has been up by a level, the stop never goes below the matching locked-in gain.
    let ratchetStop = 0;
    for (const [lvl, lock] of ratchetLevels(cfg.ratchet)) if (p.high >= p.entry * (1 + lvl / 100)) ratchetStop = Math.max(ratchetStop, p.entry * (1 + lock / 100));
    // At +breakevenPct% (default 1) the stop moves to breakeven; from trailStart% on it follows the high.
    const be = cfg.breakevenPct > 0 && p.high >= p.entry * (1 + cfg.breakevenPct / 100);
    const dist = p.high >= p.entry * 1.07 ? cfg.trail7Pct : p.high >= p.entry * 1.04 ? cfg.trail4Pct : cfg.trailPct;
    const trailing = p.high >= p.entry * (1 + cfg.trailStart / 100) ? p.high * (1 - dist / 100) : 0;
    if (!be && !trailing && !ratchetStop) return;
    const ns = tickFloor(Math.max(be ? p.entry * 1.001 : 0, trailing, ratchetStop), this.tk(p.symbol));
    if (ns < p.stop * 1.001) return;
    if (p.live && p.slId) {
      try { await this.d.modify(token, p.slId, { order_type: "SL", trigger_price: ns, price: tickFloor(ns * 0.993, this.tk(p.symbol)), quantity: p.qty }); }
      catch (e) { this.log("warn", `Could not raise stop for ${p.symbol}: ${(e as Error).message}`, p.symbol); return; }
    }
    this.log("info", `Trailing stop ${p.symbol}: ${p.stop} -> ${ns}`, p.symbol);
    p.stop = ns;
  }

  private exitPrice(p: Pos, q: Record<string, Quote>, attempt: number) {
    const v = q[`NSE:${p.symbol}`];
    const bid = v?.depth?.buy?.[0]?.price ?? v?.last_price ?? p.entry;
    const askNow = v?.depth?.sell?.[0]?.price ?? v?.last_price ?? p.entry;
    return isShort(p) ? tickCeil(askNow * (1 + 0.003 + 0.004 * attempt), this.tk(p.symbol)) : tickFloor(bid * (1 - 0.003 - 0.004 * attempt), this.tk(p.symbol));
  }

  private async beginExit(token: string, p: Pos, reason: string, q: Record<string, Quote>) {
    p.exitReason = reason;
    if (!p.live) {
      const v = q[`NSE:${p.symbol}`];
      const px = isShort(p) ? (v?.depth?.sell?.[0]?.price ?? (v?.last_price ?? p.entry) * 1.0005) : (v?.depth?.buy?.[0]?.price ?? (v?.last_price ?? p.entry) * 0.9995);
      this.closeTrade(p, px, reason); return;
    }
    const sl = p.slId;
    if (sl) {
      // Atomic hand-over: the resting stop order BECOMES the exit order in one broker call, so the position is never without
      // a stop. If the call fails (API down, IP rejected, ...) the stop simply stays in place and we try again next tick.
      try {
        await this.d.modify(token, sl, { order_type: "LIMIT", price: this.exitPrice(p, q, 0) });
        p.exitId = sl; p.slId = undefined; p.state = "exiting"; p.exitAttempt = 1; p.exitT = this.d.now().getTime(); p.convFail = 0;
        this.log("info", `Exit ${p.symbol}: stop order converted into the exit order (${reason}); the position stayed protected`, p.symbol);
        return;
      } catch (e) {
        p.convFail = (p.convFail ?? 0) + 1;
        this.log("warn", `Could not convert the stop for ${p.symbol} into an exit (${(e as Error).message}); the stop stays active (try ${p.convFail}/${MAX_CONVERT_FAILS})`, p.symbol);
        if (p.convFail < MAX_CONVERT_FAILS) return;
        this.log("error", `Stop conversion keeps failing for ${p.symbol}; falling back to cancel-and-replace`, p.symbol);
      }
      try { await this.d.cancel(token, sl); p.slId = undefined; }
      catch (e) {
        // Stop order may have just executed. Re-check next tick instead of risking a double sell.
        this.log("warn", `Could not cancel stop for ${p.symbol} (${(e as Error).message}); re-checking`, p.symbol); return;
      }
    }
    p.state = "exiting"; p.exitAttempt = 0;
    let existing: Order[] = [];
    try { existing = await this.d.orders(token); } catch { /* the duplicate check is best-effort here */ }
    await this.placeExit(token, p, q, existing);
  }

  /** An unfilled exit is repriced IN PLACE (modify) when possible, never cancelled and re-sent, so it cannot be doubled. */
  private async repriceExit(token: string, p: Pos, q: Record<string, Quote>) {
    const attempt = p.exitAttempt ?? 1;
    try {
      await this.d.modify(token, p.exitId!, { order_type: "LIMIT", price: this.exitPrice(p, q, attempt) });
      p.exitAttempt = attempt + 1; p.exitT = this.d.now().getTime();
      this.log("info", `Exit ${p.symbol} repriced (try ${attempt + 1}, ${p.exitReason})`, p.symbol);
    } catch (e) {
      this.log("warn", `Could not reprice exit for ${p.symbol} (${(e as Error).message}); cancelling it to re-send`, p.symbol);
      try { await this.d.cancel(token, p.exitId!); } catch { /* may have just filled */ }
    }
  }

  private async placeExit(token: string, p: Pos, q: Record<string, Quote>, orders: Order[] = []) {
    // Never send a second exit if the broker may already hold one (a timeout after the broker accepted the first).
    const side = isShort(p) ? "BUY" : "SELL";
    const prior = orders.find((o) => o.tradingsymbol === p.symbol && o.transaction_type === side && o.tag === "atrader" && LIVE_ORDER.has(o.status) && o.order_id !== p.entryOrderId && o.order_id !== p.slId && orderMs(o.order_timestamp) >= p.entryT - 60_000);
    if (prior) {
      if (prior.status === "COMPLETE") { this.closeTrade(p, prior.average_price, p.exitReason ?? "exit"); return; }
      p.exitId = prior.order_id; p.exitT = this.d.now().getTime(); p.exitAttempt = p.exitAttempt ?? 1;
      this.log("warn", `Exit for ${p.symbol} already at the broker (order ${prior.order_id}); not sending another`, p.symbol);
      // An orphan stop (its placement reply was lost) is a TRIGGER order: make it an exit order so it cannot sit there and fire later.
      if (prior.status === "TRIGGER PENDING") { try { await this.d.modify(token, prior.order_id, { order_type: "LIMIT", price: this.exitPrice(p, q, p.exitAttempt) }); } catch (e) { this.log("warn", `Could not convert the orphan stop for ${p.symbol}: ${(e as Error).message}`, p.symbol); } }
      return;
    }
    const attempt = p.exitAttempt ?? 0;
    const short = isShort(p);
    const price = this.exitPrice(p, q, attempt);
    try {
      p.exitId = await this.d.place(token, { exchange: "NSE", tradingsymbol: p.symbol, transaction_type: short ? "BUY" : "SELL", order_type: "LIMIT", price, quantity: p.qty, product: "MIS", validity: "DAY", tag: "atrader" });
      p.exitT = this.d.now().getTime(); p.exitAttempt = attempt + 1;
      this.log("info", `Exit order ${p.symbol} @ ${price} (try ${attempt + 1}, ${p.exitReason})`, p.symbol);
    } catch (e) { this.log("error", `Exit order failed for ${p.symbol}: ${(e as Error).message}`, p.symbol); }
  }

  private async entries(token: string, q: Record<string, Quote>, ctl: Control, cfg: Cfg, dayPnl: number) {
    const live = ctl.mode === "live";
    const now = this.d.now().getTime();
    const mine = this.st.positions.filter((p) => p.live === live);
    this.why = "";
    if (mine.length >= cfg.maxPositions) { this.why = `all ${cfg.maxPositions} position slots are in use`; return; }
    if (this.st.trades.filter((x) => x.live === live).length + mine.length >= cfg.maxTradesPerDay) { this.why = `daily trade cap reached (${cfg.maxTradesPerDay})`; return; }
    const bad = (this.st.badUntil ??= {});
    // Risk budget: money at stake = what each open position loses if its stop is hit. A stop that has been trailed up to
    // or above the buy price risks nothing, so that trade no longer uses up any of the budget and the capital can work again.
    const openRisk = mine.reduce((a, p) => a + (p.state === "open" ? Math.max(0, isShort(p) ? p.stop - p.entry : p.entry - p.stop) * p.qty : (p.entry * p.qty * cfg.stopPct) / 100), 0);
    const riskRoom = cfg.totalRisk * (this.st.cautious ? 0.5 : 1) - openRisk;
    if (mine.length > 0 && riskRoom < cfg.minRiskRoom) { this.why = `open positions already risk ₹${r2(openRisk)} of the ₹${r2(cfg.totalRisk * (this.st.cautious ? 0.5 : 1))} risk budget (a trade whose stop is above its buy price stops counting)`; return; }
    const baseScale = Math.min(ctl.scale ?? 0.5, this.st.cautious ? 0.5 : 1);
    const riskBase = cfg.riskPerTrade * baseScale;
    const budgetLeft = cfg.killLoss + dayPnl;
    const cands: { s: string; sig: Signal; short?: boolean }[] = [];
    const shortsOpen = mine.filter(isShort).length;
    const counts: Record<string, number> = {};
    let confirming = 0, blocked = 0;
    const mins = istParts(this.d.now()).minutes;
    const rvOf = (s: string): number | null => {
      const v = q[`NSE:${s}`]; const adv = this.d.adv?.(s);
      return v && adv ? rvolOf(v.volume ?? 0, adv, mins) : null;
    };
    for (const s of this.watch) {
      const rv = rvOf(s);
      const typ = this.d.typicalRvol?.() ?? 1;
      const runner = cfg.runnerRvol > 0 && rv !== null && rv >= cfg.runnerRvol && rv >= 2 * typ;
      let sig = cfg.shorts === "only" ? ({ ok: false, why: "long side off", score: 0, ask: 0, bid: 0 } as Signal) : signal(q[`NSE:${s}`], this.hist.get(s) ?? [], runner ? { ...cfg, maxChg: cfg.runnerMaxChg, maxVwapDistPct: cfg.runnerMaxVwapDist } : cfg);
      let short = false;
      if (!sig.ok && cfg.shorts !== "off") {
        const ss = shortSignal(q[`NSE:${s}`], this.hist.get(s) ?? [], cfg);
        if (ss.ok) { sig = ss; short = true; } else if (cfg.shorts === "only") sig = ss;
      }
      if (sig.feat && rv !== null && !short) { sig.feat.rvol = rv; if (runner) sig.feat.runner = true; }
      this.confirm.set(s, sig.ok ? (this.confirm.get(s) ?? 0) + 1 : 0);
      if (!sig.ok) { counts[sig.why] = (counts[sig.why] ?? 0) + 1; continue; }
      if ((this.confirm.get(s) ?? 0) < cfg.confirmTicks) { confirming++; continue; }
      if (this.st.positions.some((p) => p.symbol === s) || this.st.stopped.includes(s) || (this.st.entries[s] ?? 0) >= cfg.maxEntriesPerSymbol) { blocked++; continue; }
      if ((bad[s] ?? 0) > now) { blocked++; continue; }
      if (short && shortsOpen >= cfg.shortMaxPositions) { blocked++; continue; }
      cands.push({ s, sig, short });
    }
    this.why = cands.length ? `${cands.length} stock(s) qualify, checking size and money` : explainIdle(counts, this.watch.length, confirming, blocked);
    cands.sort((a, b) => b.sig.score - a.sig.score);
    let skip = "";
    for (const { s, sig, short } of cands) {
      try { // a failure on one stock must not stop us trying the next
        const invested = this.st.positions.filter((p) => p.live === live).reduce((acc, p) => acc + p.entry * p.qty, 0);
        const px = short ? tickFloor(sig.bid, this.tk(s)) : tickCeil(sig.ask, this.tk(s));
        const perShareRisk = (px * cfg.stopPct) / 100;
        const runner = !short && !!sig.feat?.runner;
        const extended = !short && !runner && (sig.feat?.chg ?? 0) >= cfg.extendedChgPct;
        // Conviction sizing: stocks in play get more risk, thin-volume stocks less. Never above the full per-trade risk
        // (and never above half of it once a stop-loss has been hit today).
        const rvNow = sig.feat?.rvol;
        const mult = short ? cfg.shortRiskScale : runner ? cfg.runnerRiskMult : extended ? cfg.extendedScale : rvNow !== undefined && rvNow < cfg.lowRvol ? cfg.lowRvolScale : 1;
        const riskCap = Math.min(riskBase * mult, cfg.riskPerTrade * (this.st.cautious ? 0.5 : 1), Math.max(riskRoom, mine.length ? 0 : Infinity));
        // Size so that hitting the stop loses about riskCap; also respect exposure caps and visible sell-side liquidity.
        let qty = Math.min(
          Math.floor(riskCap / perShareRisk),
          Math.floor(cfg.maxPosExposure / px),
          Math.floor((cfg.capital * cfg.leverage - invested) / px),
          Math.floor((sig.askQty ?? 0) * 0.5),
        );
        if (qty < 1) { skip = "the exposure cap or visible order-book depth leaves no room"; continue; }
        if (qty * px < cfg.minTradeValue) { skip = `the position would be under ₹${cfg.minTradeValue}, too small to be worth the charges`; continue; }

        // Money check: our own ledger and (live) the broker's real free balance + exact margin for this order.
        const b = this.budget(live, cfg);
        let free = b.free;
        if (live && this.kiteFree !== null) free = Math.min(free, this.kiteFree);
        const marginFor = async (n: number) => ((live || cfg.realMargin) && this.d.orderMargin ? (await this.d.orderMargin(token, { symbol: s, qty: n, price: px, side: short ? "SELL" : "BUY" })).total : (n * px) / cfg.paperLev);
        let required = await marginFor(qty);
        if (required > free) {
          const smaller = Math.floor(qty * (free / required) * 0.95);
          if (smaller < 1) { this.log("info", `Skipped ${s}: needs ₹${r2(required)} margin but only ₹${r2(free)} is free`, s); bad[s] = now + 120_000; skip = "there isn't enough free margin"; continue; }
          qty = smaller;
          required = await marginFor(qty);
          if (required > free) { this.log("info", `Skipped ${s}: still needs ₹${r2(required)} but only ₹${r2(free)} is free`, s); bad[s] = now + 120_000; skip = "there isn't enough free margin"; continue; }
        }
        const risk = qty * perShareRisk;
        if (budgetLeft < 1.2 * risk) { skip = "the day's loss budget is too small for another trade"; continue; }

        const pos: Pos = { id: `${s}-${now}`, symbol: s, live, runner, qty, side: short ? "short" : undefined, entry: px, entryBase: px, margin: required, state: "entering", stop: 0, target: 0, high: px, entryT: now, feat: sig.feat, whyBuy: sig.feat ? (short ? whyShortText(sig.feat) : whyBuyText(sig.feat)) : undefined };
        this.st.entries[s] = (this.st.entries[s] ?? 0) + 1;
        this.confirm.set(s, 0);
        if (live) {
          // If the request errors or times out the broker may still have taken the order: remember it so reconcile() can find it.
          const side = short ? "SELL" : "BUY";
          const mark = { symbol: s, side: side as "BUY" | "SELL", t: now };
          (this.st.unsure ??= []).push(mark);
          pos.entryOrderId = await this.d.place(token, { exchange: "NSE", tradingsymbol: s, transaction_type: short ? "SELL" : "BUY", order_type: "LIMIT", price: px, quantity: qty, product: "MIS", validity: "DAY", tag: "atrader" });
          this.st.unsure = (this.st.unsure ?? []).filter((x) => x !== mark);
          this.st.positions.push(pos);
          this.log("info", `${short ? "SHORT " : ""}Entry order ${s} ${qty} @ ${px} (≈₹${Math.round(qty * px)} exposure, ₹${Math.round(required)} margin, ≈₹${Math.round(risk)} at risk, ₹${Math.round(openRisk)} already at risk in open trades${this.st.cautious ? " · half size after today's stop-out" : ""}${extended ? ` · already up ${sig.feat?.chg}% today, so half the risk` : ""}; budget free after: ₹${r2(free - required)})`, s);
        } else {
          this.st.positions.push(pos);
          await this.becomeOpen(token, pos, px, qty, cfg);
        }
        this.why = "";
        return; // one new entry per tick
      } catch (e) {
        bad[s] = now + 600_000;
        skip = `an error occurred (${(e as Error).message.slice(0, 60)})`;
        this.log("error", `Skipped ${s}: ${(e as Error).message}. Trying the next candidate.`, s);
      }
    }
    if (skip) this.why = `${cands.length} stock(s) qualify but ${skip}`;
  }
}
