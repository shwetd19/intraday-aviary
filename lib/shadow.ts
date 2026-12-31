import path from "node:path";
import * as kite from "./kite";
import { istParts } from "./ist";
import { getScan } from "./scanCache";
import { getAdv } from "./advStore";
import { rvolOf } from "./rvol";
import { shadowStrategyPersist } from "./db";
import { cachedQuotes } from "./traderDeps";
import { dataDir, loadToken } from "./tokenStore";
import { type Cfg, type Deps, Trader, tcfg, writeControl } from "./trader";

/**
 * Paper-only copies of the trader that test one change each. They share the live bot's market data and
 * can NEVER place an order: place / cancel / modify throw, and they are forced into paper mode.
 */
function makeShadow(name: string, select: (cfg: Cfg, minutes: number) => string[], override: Partial<Cfg>, now: () => Date = () => new Date()) {
  const dir = path.join(dataDir(), "shadow", name);
  writeControl(dir, { mode: "paper", paused: false, flatten: false, scale: 0.5 });  // 0.5 is the default, so it never expires
  const blocked = async () => { throw new Error("shadow strategies never place orders"); };
  const deps: Deps = {
    token: loadToken,
    now,
    dir: () => dir,
    universe: async (_t, cfg) => select(cfg, istParts(now()).minutes),
    quotes: (token, symbols) => cachedQuotes(token, symbols),
    orders: async () => [],
    place: blocked, cancel: blocked, modify: blocked,
    orderMargin: kite.orderMargin, // a margin CALCULATION only (used when realMargin is on); it cannot place an order
    persist: shadowStrategyPersist(name),
  };
  return new Trader(deps, () => ({ ...tcfg(), pullback: false, ...override })); // experiments keep breakout entries unless they say otherwise
}

/** "Stocks in play": same entry rules, but only stocks trading far above their normal volume, and a wider gain band. */
export function selectRvol(cfg: Cfg, minutes: number): string[] {
  const scan = getScan();
  if (!scan) return [];
  const adv = getAdv();
  const wide = scan.rows.filter((r) => r.chg >= 1 && r.chg <= 12 && !r.nearCircuit && r.tcr >= cfg.minTurnover / 1e7);
  adv.want([...wide].sort((a, b) => b.chg - a.chg).map((r) => r.s));
  return wide
    .map((r) => ({ s: r.s, rv: rvolOf(r.vol, adv.get(r.s), minutes) }))
    .filter((r) => r.rv !== null && r.rv >= 2)
    .sort((a, b) => (b.rv ?? 0) - (a.rv ?? 0))
    .slice(0, 40)
    .map((r) => r.s);
}

/** Calm movers only: up 1% to 4% (the live bot's list is dominated by the biggest gainers). */
export function selectBand(cfg: Cfg): string[] {
  const scan = getScan();
  if (!scan) return [];
  return scan.rows
    .filter((r) => r.chg >= 1 && r.chg <= 4 && !r.nearCircuit && r.tcr >= cfg.minTurnover / 1e7)
    .sort((a, b) => b.chg - a.chg)
    .slice(0, 60)
    .map((r) => r.s);
}

/** Same candidates as the live bot, but trading the afternoon (12:00 to 14:30) that live skips. */
export const selectLate = (): string[] => getScan()?.core ?? [];

/** Weak stocks (down 1% to 5%) for the paper short-selling experiment. */
export const selectLosers = (): string[] => getScan()?.losers ?? [];

const FIRE: Partial<Cfg> = {
  capital: 1_000_000, maxPositions: 300, maxTradesPerDay: 5000, totalRisk: 1e9, killLoss: 1e9, leverage: 1000, minRiskRoom: 0,
  lockPeak: 1e9, entryTo: 14 * 60 + 30, maxEntriesPerSymbol: 3,
};

/** The day's big movers (up 4% or more, not yet at their price limit), biggest first: our own version of an intraday gainers screener. */
export function selectSurge(cfg: Cfg): string[] {
  const scan = getScan();
  if (!scan) return [];
  return scan.rows
    .filter((r) => r.chg >= 4 && !r.nearCircuit && r.tcr >= cfg.minTurnover / 1e7)
    .sort((a, b) => b.chg - a.chg)
    .slice(0, 40)
    .map((r) => r.s);
}

/**
 * "Surge" (paper only): a discretionary trader's manual method. Buy the day's big movers while they are still rising, ride them towards the
 * upper circuit, and get out fast when they turn.
 *  - Money: Rs 2,000 capital, 5x intraday leverage = Rs 10,000, split over 2 positions of Rs 5,000. The REAL margin is asked from
 *    Zerodha for every order, because many fast movers get less than 5x (or none), which shrinks the position.
 *  - Entry: up 5% to 17% on the day, at least 3% of room below the upper circuit, above the day's average price, buy-heavy book, rising.
 *  - Exit: stop 3% below the buy price; once up 1% the stop follows 2% below the highest price; sell just below the upper circuit;
 *    sell early when sellers take over the book; close a trade that is not in profit after 40 minutes.
 *  - Hours: entries 09:20 to 11:45, everything closed at 12:00. No cap on the number of trades; the day stops after a Rs 1,000 loss.
 */
const SURGE: Partial<Cfg> = {
  capital: 2000, leverage: 5, paperLev: 5, realMargin: true,
  maxPositions: 2, maxPosExposure: 5000, minTradeValue: 1000,
  riskPerTrade: 1e6, totalRisk: 1e9, minRiskRoom: 0, // size comes from the Rs 5,000 position cap, not from a risk amount
  maxTradesPerDay: 5000, maxEntriesPerSymbol: 3, killLoss: 1000, lockPeak: 1e9,
  minChg: 5, maxChg: 17, maxVwapDistPct: 0, minCircuitRoomPct: 3,
  stopPct: 3, breakevenPct: 0, trailStart: 1, trailPct: 2, trail4Pct: 2, trail7Pct: 2,
  targetPct: 30, circuitExitPct: 0.5,
  entryFrom: 9 * 60 + 20, entryTo: 11 * 60 + 45, eodExit: 12 * 60,
  runnerRvol: 0, shorts: "off", ratchet: "",
};

export function makeShadows(now?: () => Date) {
  return [
    makeShadow("surge", selectSurge, SURGE, now),
    makeShadow("rvol", selectRvol, { minChg: 1, maxChg: 12 }, now),
    makeShadow("late", selectLate, { entryFrom: 12 * 60, entryTo: 14 * 60 + 30 }, now),
    // Fewer, higher-quality trades: stronger buy imbalance, longer confirmation, firmer momentum, and enough recent movement to beat charges.
    makeShadow("strict", selectLate, { dimbMin: 0.5, confirmTicks: 6, momentumMinPct: 0.2, minRangePct: 0.35 }, now),
    // Hypothesis from day 1 (14 trades, treat with suspicion): stocks that are not already extended did better.
    makeShadow("band", selectBand, { minChg: 1, maxChg: 4 }, now),
    // Hypothesis from day 1: all 3 winners had a sell-heavy whole book behind a buy-heavy front of book.
    makeShadow("wbneg", selectLate, { wholeBookMax: -0.1 }, now),
    // Short side: sell weak stocks with sell-heavy books (mirror of the long rules). Paper only.
    makeShadow("short", selectLosers, { shorts: "only" }, now),
    // Mean-reversion idea from day 2 data: strong stocks (up 1-5%, above VWAP, buy-heavy book) bought on a 0.3-1.5% pullback instead of at the high.
    makeShadow("dip", selectLate, { pullback: true }, now),
    // "Firehose" (paper only): takes EVERY signal the live rules produce - no position limit, no trade cap, no loss limit, ~Rs 30 risk each -
    // so we collect 100+ trades a day at zero cost and can tell whether the signal itself has any edge after charges.
    makeShadow("fire", selectLate, FIRE, now),
    makeShadow("fireshort", selectLosers, { ...FIRE, shorts: "only", shortMaxPositions: 500 }, now),
    // The common advice "cut losses short, let profits run": same firehose signals, but the early order-flow exit only applies to trades that are not in profit;
    // winners are left to the trailing stop. Offline replay on the Nov 9 firehose looked better but came from ~10 trades, so this is the forward test.
    makeShadow("fireRun", selectLate, { ...FIRE, flowLossOnly: true }, now),
    // A/B control: the day-1 live entry rules (no chase filters), so we can see if the new filters really help.
    makeShadow("old", selectLate, { maxChg: 6, maxVwapDistPct: 0 }, now),
  ];
}
