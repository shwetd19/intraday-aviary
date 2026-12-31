/**
 * BOT RULEBOOK — INTRADAY VOLUME-BREAKOUT (LONG + SHORT), as pure functions so the live bot, paper mode and the backtester
 * all run exactly the same rules. Section numbers refer to the rulebook. Every number is a starting value to test.
 */

const num = (k: string, d: number) => (process.env[k] ? Number(process.env[k]) : d);

export const bcfg = () => ({
  // 0. Settings
  capital: num("TRADER_CAPITAL", 3000),
  riskPct: num("BRK_RISK_PCT", 0.5), // RISK_PER_TRADE (start live at 0.25)
  dayLossPct: num("BRK_DAY_LOSS_PCT", 1.5), // MAX_DAILY_LOSS (realised)
  maxLosers: num("BRK_MAX_LOSERS", 3), // MAX_LOSING_TRADES_DAY
  maxPositions: num("BRK_MAX_POSITIONS", 3), // MAX_OPEN_POSITIONS
  volMult: num("BRK_VOL_MULT", 5), // RVOL_MIN
  bigTradeMult: num("BRK_BIG_TRADE_MULT", 20), // BIG_TRADE_MULT
  closeTopFrac: 0.3, // CLOSE_STRENGTH
  maxUpPct: num("BRK_MAX_MOVE_PCT", 7), // MAX_MOVE_FROM_PREV
  minCircuitRoomPct: num("BRK_MIN_CIRCUIT_GAP_PCT", 5), // MIN_GAP_TO_CIRCUIT
  maxStopPct: num("BRK_MAX_STOP_PCT", 2), // MAX_STOP_DISTANCE
  checkFrom: 9 * 60 + 30, // ENTRY_WINDOW
  checkTo: 14 * 60 + 30,
  timeExit: 15 * 60 + 10, // SQUARE_OFF_TIME
  flowRatio: 1.5, // 3.6 / 4.6: BUY_VOL > SELL_VOL x 1.5 (mirror for shorts)
  avgTradeWarmupMin: 30, // 1.4: average trade size from today's ticks once 30 minutes of data exist
  shorts: process.env.BRK_SHORTS !== "false", // section 4 (set false for longs only)
  // Live choices (each can be switched back to the rulebook):
  onePerStock: process.env.BRK_ONE_PER_STOCK !== "false", // 7.1; false = may trade a stock again after the previous trade closed
  liveDayLimits: process.env.BRK_LIVE_DAY_LIMITS !== "false",
  paperDayLimits: process.env.BRK_PAPER_DAY_LIMITS === "true", // PAPER never stops for the day unless this is set (every signal is tested) // 7.3-7.5 in LIVE; false = never stop new entries for the day
  beCoverCharges: process.env.BRK_BE_COVER_CHARGES !== "false", // 6.2: the "entry" stop also covers the round-trip charges, so a 1R winner cannot end as a net loss
  swap: process.env.BRK_SWAP === "true", // all slots full + a much stronger signal: close the weakest trade (below +0.5R, not yet at 1R) to take it
  swapVolX: num("BRK_SWAP_VOL_X", 10), // "much stronger" = volume at least this x normal
  // Dec 14: 20 swaps in one day, most of trades only 0-5 min old, lost Rs 458 in charges and spread (the other 16 trades made +Rs 366).
  // A trade must have had this many minutes since its fill before it can be swapped out.
  swapMinHoldMin: num("BRK_SWAP_MIN_HOLD_MIN", 10),
  // 1. Stock list
  minPrice: num("BRK_MIN_PRICE", 20),
  maxPrice: num("BRK_MAX_PRICE", 2000),
  minAvgValue: num("BRK_MIN_AVG_VALUE", 3e7), // Rs 3 crore average daily traded value (20 days)
  bands: [10, 20],
  baselineDays: 20,
  maxSubscribe: 3000, // one Kite WebSocket connection carries at most 3000 instruments
  // 5. Orders
  entryBufPct: 0.1, // LIMIT at last price +/- 0.1%
  entryTimeoutSec: 120, // not filled within 2 minutes -> cancel
  exitTimeoutSec: 15, // live: an unfilled exit is repriced after this long
  trailLookback: 3,
});
export type BCfg = ReturnType<typeof bcfg>;
export type Side = "long" | "short";

/**
 * A 5-minute candle. bv/sv = volume traded at the offer (buyers lifting) / at the bid (sellers hitting); bigB/bigS/bigN =
 * number of BIG trades by side. They are only known when the candle was built from live ticks (undefined in a backtest).
 */
export type Candle = { t: number; slot: string; o: number; h: number; l: number; c: number; v: number; partial?: boolean; bv?: number; sv?: number; bigB?: number; bigS?: number; bigN?: number };

export const r2 = (x: number) => Math.round(x * 100) / 100;
export const tickFloor = (p: number, t = 0.05) => r2(Math.floor(p / t + 1e-9) * t);
export const tickCeil = (p: number, t = 0.05) => r2(Math.ceil(p / t - 1e-9) * t);
export const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
/** "09:15", "09:20", ... for a minute-of-day (IST). */
export const slotOf = (minutes: number) => hhmm(minutes - (minutes % 5));
const flowKnown = (c: Candle) => c.bv !== undefined && c.sv !== undefined;

export type EntryCtx = {
  candle: Candle;
  closeMinutes: number; // IST minute-of-day at which the candle closed
  dayHighBefore: number; // the day's high so far, NOT counting this candle
  dayLowBefore: number; // the day's low so far, NOT counting this candle
  vwap: number;
  prevClose: number;
  upperCircuit: number;
  lowerCircuit: number;
  normalVol: number | undefined; // NORMAL_VOL[slot]
  account: { tradedToday: boolean; open: number; dayStopped: string | null };
};
export type Check = { name: string; ok: boolean; value: string };
export type EntryResult = { ok: boolean; reason: string; volX: number; checks: Check[] };

/** Section 3 (long) or 4 (short): every condition must be true. 4.9 (short allowed) is checked with the broker at order time. */
export function entryCheck(x: EntryCtx, side: Side, cfg: BCfg): EntryResult {
  const c = x.candle;
  const L = side === "long";
  const volX = x.normalVol && x.normalVol > 0 ? c.v / x.normalVol : 0;
  const move = x.prevClose > 0 ? ((c.c - x.prevClose) / x.prevClose) * 100 * (L ? 1 : -1) : Infinity;
  const gap = L ? (x.upperCircuit > 0 ? ((x.upperCircuit - c.c) / c.c) * 100 : -Infinity) : x.lowerCircuit > 0 ? ((c.c - x.lowerCircuit) / c.c) * 100 : -Infinity;
  const range = c.h - c.l;
  const checks: Check[] = [
    { name: "complete candle", ok: !c.partial, value: c.partial ? "bot started mid-candle" : "yes" },
    { name: "time 09:30-14:30", ok: x.closeMinutes >= cfg.checkFrom && x.closeMinutes <= cfg.checkTo, value: hhmm(x.closeMinutes) },
    { name: `volume >= ${cfg.volMult}x normal`, ok: volX >= cfg.volMult, value: x.normalVol ? `${r2(volX)}x (${c.v} vs ${Math.round(x.normalVol)})` : "no baseline" },
    L
      ? { name: "close above day high", ok: x.dayHighBefore > 0 && c.c > x.dayHighBefore, value: `${c.c} vs ${x.dayHighBefore}` }
      : { name: "close below day low", ok: x.dayLowBefore > 0 && c.c < x.dayLowBefore, value: `${c.c} vs ${x.dayLowBefore}` },
    L
      ? { name: "green, close in top 30%", ok: c.c > c.o && c.c >= c.h - cfg.closeTopFrac * range, value: `O ${c.o} H ${c.h} L ${c.l} C ${c.c}` }
      : { name: "red, close in bottom 30%", ok: c.c < c.o && c.c <= c.l + cfg.closeTopFrac * range, value: `O ${c.o} H ${c.h} L ${c.l} C ${c.c}` },
    L
      ? { name: "close above VWAP", ok: x.vwap > 0 && c.c > x.vwap, value: `${c.c} vs ${r2(x.vwap)}` }
      : { name: "close below VWAP", ok: x.vwap > 0 && c.c < x.vwap, value: `${c.c} vs ${r2(x.vwap)}` },
  ];
  // 3.6 / 4.6 need tick data; a backtest on candles only skips them (9.1).
  if (flowKnown(c)) checks.push(L
    ? { name: `buy vol > ${cfg.flowRatio}x sell vol`, ok: c.bv! > c.sv! * cfg.flowRatio, value: `buy ${c.bv} / sell ${c.sv}` }
    : { name: `sell vol > ${cfg.flowRatio}x buy vol`, ok: c.sv! > c.bv! * cfg.flowRatio, value: `sell ${c.sv} / buy ${c.bv}` });
  checks.push(
    { name: `${L ? "up" : "down"} <= ${cfg.maxUpPct}% from prev close`, ok: move <= cfg.maxUpPct, value: `${r2(move)}%` },
    { name: `>= ${cfg.minCircuitRoomPct}% from ${L ? "upper" : "lower"} circuit`, ok: gap >= cfg.minCircuitRoomPct, value: `${r2(gap)}%` },
    // 7. Account checks
    { name: "no trade in this stock today", ok: !x.account.tradedToday, value: x.account.tradedToday ? "already traded" : "no" },
    { name: `fewer than ${cfg.maxPositions} open`, ok: x.account.open < cfg.maxPositions, value: `${x.account.open} open` },
    { name: "daily limits not hit", ok: !x.account.dayStopped, value: x.account.dayStopped ?? "ok" },
  );
  const fail = checks.find((k) => !k.ok);
  return { ok: !fail, reason: fail ? `${fail.name} (${fail.value})` : "all rules met", volX: r2(volX), checks };
}

export type Plan = { ok: true; limit: number; stop: number; R: number; qty: number } | { ok: false; reason: string };

/** Section 5: limit price, stop (signal candle low - 1 tick / high + 1 tick), R and quantity. `last` = price at the candle close. */
export function planTrade(last: number, candle: Pick<Candle, "h" | "l">, tick: number, side: Side, cfg: BCfg): Plan {
  const L = side === "long";
  const limit = L ? tickCeil(last * (1 + cfg.entryBufPct / 100), tick) : tickFloor(last * (1 - cfg.entryBufPct / 100), tick);
  const stop = r2(L ? candle.l - tick : candle.h + tick);
  const R = r2(Math.abs(limit - stop));
  if (L ? stop >= limit : stop <= limit) return { ok: false, reason: `stop ${stop} is on the wrong side of the entry ${limit}` };
  if ((R / limit) * 100 > cfg.maxStopPct) return { ok: false, reason: `stop ${stop} is ${r2((R / limit) * 100)}% from the entry ${limit} (max ${cfg.maxStopPct}%)` };
  const qty = Math.floor(((cfg.capital * cfg.riskPct) / 100) / R);
  if (qty < 1) return { ok: false, reason: `risk of Rs ${r2((cfg.capital * cfg.riskPct) / 100)} is less than one share's risk (Rs ${R})` };
  return { ok: true, limit, stop, R, qty };
}

/** best = most favourable price since the fill (highest for a long, lowest for a short), including this candle. */
export type ExitState = { side: Side; entry: number; R: number; best: number; hit1R: boolean; halfDone: boolean };
export type ExitAction = { kind: "stopToEntry" } | { kind: "sellHalf" } | { kind: "sellAll"; reason: string };

/** Section 6, at every candle close, in order (6.1, the exchange stop, is not decided here). */
export function exitCheck(s: ExitState, candle: Candle, prev: Candle[], vwap: number, cfg: BCfg): ExitAction[] {
  const L = s.side === "long";
  const fav = (n: number) => (L ? s.best >= s.entry + n * s.R : s.best <= s.entry - n * s.R);
  const out: ExitAction[] = [];
  const reached1R = s.hit1R || fav(1);
  if (!s.hit1R && reached1R) out.push({ kind: "stopToEntry" }); // 6.2
  let half = s.halfDone;
  if (!half && fav(2)) { out.push({ kind: "sellHalf" }); half = true; } // 6.3
  const look = prev.slice(-cfg.trailLookback);
  const c = candle.c;
  if (half && look.length === cfg.trailLookback) { // 6.4
    const lvl = L ? Math.min(...look.map((k) => k.l)) : Math.max(...look.map((k) => k.h));
    if (L ? c < lvl : c > lvl) { out.push({ kind: "sellAll", reason: `trailing exit (close ${c} ${L ? "below the 3-candle low" : "above the 3-candle high"} ${lvl})` }); return out; }
  }
  if (!reached1R && vwap > 0 && (L ? c < vwap : c > vwap)) { // 6.5
    out.push({ kind: "sellAll", reason: `failed breakout (close ${c} back ${L ? "below" : "above"} VWAP ${r2(vwap)} before 1R)` });
    return out;
  }
  const against = L ? (candle.bigS ?? 0) > 0 && c < candle.o : (candle.bigB ?? 0) > 0 && c > candle.o; // 6.6
  if (against) out.push({ kind: "sellAll", reason: `opposite pressure (big ${L ? "SELL" : "BUY"} trade and the candle closed against us)` });
  return out;
}

/** 7.3 / 7.4. Losing trade = lost money before charges (a stop at the entry price is not counted as a loss). */
export function dayStop(realizedNet: number, losers: number, cfg: BCfg): string | null {
  const lim = (cfg.capital * cfg.dayLossPct) / 100;
  if (realizedNet <= -lim) return `realised loss Rs ${r2(-realizedNet)} reached the ${cfg.dayLossPct}% limit (Rs ${r2(lim)})`;
  if (losers >= cfg.maxLosers) return `${losers} losing trades today (limit ${cfg.maxLosers})`;
  return null;
}

/** Circuit band in % from the upper limit and the previous close (rounded to the nearest listed band). */
export function bandOf(upper: number | undefined, prevClose: number | undefined): number | null {
  if (!upper || !prevClose) return null;
  const pct = ((upper - prevClose) / prevClose) * 100;
  for (const b of [2, 5, 10, 20]) if (Math.abs(pct - b) <= Math.max(0.6, b * 0.1)) return b;
  return null;
}
