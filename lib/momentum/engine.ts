import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { istParts } from "../ist";
import { fees } from "../fees";
import { orderMs, type Persist, type Trade } from "../trader";
import type { Tick } from "../breakout/candles";
import type { MStock } from "./universe";
import type { Order } from "../kite";
import { notifyOnce } from "../notify";
import type { BotMode } from "./botControl";

/**
 * MOMENTUM (PAPER ONLY) — a discretionary trader's manual method, checked on every live tick (about once a second) instead of on
 * 5-minute candles:
 *  - LONG: a big gainer (up >= 5% on the day) where buyers are piling in: the order book holds at least 2x more buy
 *    quantity than sell quantity, the last 60 seconds of trades were mostly buyers lifting the offer, and the price is at
 *    the day's high and above the day's average price. All of that must stay true for 15 seconds in a row.
 *    Sell when the price falls 2% below the highest price since the buy (this is also the first stop: 2% below the buy).
 *  - SHORT: a big loser (down >= 7% on the day), the mirror image. Buy back when the price rises 2% above the lowest
 *    price since the short.
 *  - Also: sell just below the upper circuit (buy back just above the lower circuit); everything closed at 15:10.
 *  - Money: Rs 10,000 at 5x intraday = Rs 50,000, split over up to 3 positions.
 * This class can never place an order: it has no broker functions at all. Fills are simulated at the bid / offer.
 */

const num = (k: string, d: number) => (process.env[k] ? Number(process.env[k]) : d);

export const mcfg = () => ({
  capital: num("MOM_CAPITAL", 10_000),
  leverage: num("MOM_LEVERAGE", 5),
  maxPositions: num("MOM_MAX_POSITIONS", 3),
  dayLoss: num("MOM_DAY_LOSS", 0), // no NEW trades after this realised loss (Rs, after charges); 0 = never stop (paper default)
  entryFrom: num("MOM_ENTRY_FROM", 9 * 60 + 30),
  entryTo: num("MOM_ENTRY_TO", 12 * 60),
  squareOff: num("MOM_SQUARE_OFF", 15 * 60 + 10),
  longs: process.env.MOM_LONGS !== "false",
  shorts: process.env.MOM_SHORTS !== "false",
  longMinChg: num("MOM_LONG_MIN_CHG", 5), // % up on the day
  longMaxChg: num("MOM_LONG_MAX_CHG", 18),
  shortMinDrop: num("MOM_SHORT_MIN_DROP", 7), // % down on the day
  shortMaxDrop: num("MOM_SHORT_MAX_DROP", 18),
  minCircuitRoom: num("MOM_MIN_CIRCUIT_ROOM", 1.5), // % between the price and the circuit limit in our direction
  bookRatio: num("MOM_BOOK_RATIO", 2), // total buy qty / total sell qty in the order book (mirror for shorts)
  flowRatio: num("MOM_FLOW_RATIO", 2), // traded at the offer / traded at the bid, last `flowWindowSec` (mirror for shorts)
  flowWindowSec: 60,
  minFlowValue: num("MOM_MIN_FLOW_VALUE", 500_000), // Rs traded in the last minute: real activity, not two small orders
  minDayValue: num("MOM_MIN_DAY_VALUE", 20_000_000), // Rs traded so far today (Rs 2 Cr): easy to get in and out
  minPrice: num("MOM_MIN_PRICE", 20),
  maxPrice: num("MOM_MAX_PRICE", 5000),
  nearExtremePct: 0.5, // price within 0.5% of the day's high (long) / low (short)
  confirmSec: num("MOM_CONFIRM_SEC", 15),
  trailPct: num("MOM_TRAIL_PCT", 2),
  stopPct: num("MOM_STOP_PCT", 2), // first stop below the buy price (above for a short); the trail takes over once it is tighter
  tightAfterPct: num("MOM_TIGHT_AFTER_PCT", 0), // once the best price is this % in profit, trail by tightTrailPct instead (0 = off)
  tightTrailPct: num("MOM_TIGHT_TRAIL_PCT", 1),
  maxLossRs: num("MOM_MAX_LOSS_RS", 0), // close as soon as the open loss at the bid/offer reaches this many rupees (0 = off)
  timeStopMin: num("MOM_TIME_STOP_MIN", 0), // after this many minutes, close unless the trade is at least timeStopGainPct up (0 = off)
  timeStopGainPct: num("MOM_TIME_STOP_GAIN_PCT", 1),
  // "Catch the jump" (0 = off): the price moved burstPct% within the last minute (flowWindowSec) on at least burstVolX x the day's
  // average volume per minute. When on, it replaces "at the day high/low": the bot buys while the jump is happening.
  burstPct: num("MOM_BURST_PCT", 0),
  burstVolX: num("MOM_BURST_VOL_X", 3),
  // Heron (0 = off): the price also moved this % in our direction over the last 5 minutes.
  rise5Pct: num("MOM_RISE5_PCT", 0),
  // "Gap fade" (0 = off): replaces every entry rule above. Once a day, at gapAt: SHORT stocks that OPENED at least gapMinPct% above
  // yesterday's close and now trade below that open, the most traded ones first. See analysis/EDGE_STUDY.md.
  gapMinPct: num("MOM_GAP_MIN_PCT", 0),
  gapMaxPct: 19,
  gapAt: 9 * 60 + 20,
  gapLateSec: 180, // connected later than this after gapAt: no trades today (the edge fades within minutes)
  gapMinValue: 5_000_000, // Rs traded since the open
  circuitExitPct: 0.5,
  profitLockPct: num("MOM_PROFIT_LOCK_PCT", 3), // once the day's P&L (closed + open, after charges) has reached this % of the budget ... (0 = off)
  profitKeepPct: num("MOM_PROFIT_KEEP_PCT", 50), // ... and then falls back to this % of its peak: close everything and take no more trades today
  maxTradesPerDay: num("MOM_MAX_TRADES_DAY", 0), // stop taking NEW trades after this many entries today (0 = no cap). Fewer trades = fewer charges.
  maxEntriesPerStock: num("MOM_MAX_ENTRIES", 2),
  cooldownMin: num("MOM_COOLDOWN_MIN", 10), // after an exit, wait before trading the same stock again
  staleSec: 30, // no tick for this long: the price is not trusted for an entry
});
export type MCfg = ReturnType<typeof mcfg>;
export type MSide = "long" | "short";

export type MPos = {
  symbol: string; token: number; side: MSide; qty: number; entry: number; best: number; stop: number;
  fillT: number; why: string; alloc: number;
  last?: number; // latest price seen (for the activity page)
  // ---- real-money positions only (live = true). A paper position never has any of these. ----
  live?: boolean;
  state?: "entering" | "open" | "exiting"; // entry order sent, filled and protected, exit order sent
  origQty?: number; limit?: number; entryOrderId?: string; unsure?: boolean; cancelSent?: boolean;
  slId?: string; slTrigger?: number; slAt?: number; slFails?: number; slFrozen?: boolean; // the stop order resting at the exchange (slFrozen: Zerodha allows only 25 changes to one order)
  exitId?: string; exitT?: number; exitAttempt?: number; wantExit?: string; exitQty?: number; exitValue?: number;
};
export type MState = {
  date: string; engine: "momentum";
  positions: MPos[]; trades: (Trade & { side: MSide })[];
  entries: Record<string, number>; lastExit: Record<string, number>;
  stopped?: string;
  dayPeak?: number; // best day P&L so far (closed + open, after charges), for the profit lock
  liveStopped?: string; // the live loss limit was reached: no more REAL trades today
  liveLossAt?: number; // when it was reached; real positions are sold, then (a minute later, nothing real left) the bot is switched to paper
  liveSwitched?: boolean; // the switch to paper was made
  gapDone?: boolean; // gap fade: today's one look at the market is done
};

type Win = { t: number; qty: number; px: number; side: 1 | -1 | 0 }[];
type Live = { tick: Tick; at: number; win: Win; prevVol?: number; okSince: Partial<Record<MSide, number>>; missAt?: Partial<Record<MSide, number>>; hist: { t: number; px: number }[] };

const r2 = (x: number) => Math.round(x * 100) / 100;
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** What the engine needs to trade real money. Without it (the default) a bot can only paper trade. */
export type MBroker = {
  token(): string | null;
  place(token: string, p: Record<string, string | number>): Promise<string>;
  cancel(token: string, id: string): Promise<void>;
  modify(token: string, id: string, p: Record<string, string | number>): Promise<void>;
  orders(token: string): Promise<Order[]>;
  orderMargin?(token: string, o: { symbol: string; qty: number; price: number; side?: "BUY" | "SELL" }): Promise<{ total: number; leverage: number }>;
  liveBalance?(token: string): Promise<number>;
  brokerPositions?(token: string): Promise<{ tradingsymbol: string; product: string; quantity: number }[]>;
};
/** The operator's setting for this bot, read fresh each time (see botControl.ts). */
export type MCtl = { mode: BotMode; budget: number; maxLoss: number; flattenAt?: number };
export type MDeps = { now(): Date; dir(): string; persist?: Persist; ctl?(): MCtl; broker?: MBroker; toPaper?(): void /* save "paper" as this bot's mode (budget unchanged) */ };

const DEAD = (st: string) => st === "REJECTED" || st === "CANCELLED";
const tickFloor = (p: number, t = 0.05) => r2(Math.floor(p / t + 1e-9) * t);
const tickCeil = (p: number, t = 0.05) => r2(Math.ceil(p / t - 1e-9) * t);
const TAG = "mbot";
const ENTRY_BUF = 0.003, EXIT_BUF = 0.003, EXIT_STEP = 0.004; // marketable limit prices: 0.3% through the quote, widening 0.4% per retry
const ENTRY_WAIT_MS = 6_000, EXIT_WAIT_MS = 4_000, MAX_EXIT_TRIES = 8;

/** Symbols currently held with real money by any bot in this process (so one bot does not mistake another's position for yours). */
const heldLive = new Map<string, Set<string>>();
/** Tests only. */
export const resetLiveRegistry = () => heldLive.clear();

export class MomentumEngine {
  private st!: MState;
  private uni = new Map<number, MStock>();
  private live = new Map<number, Live>();
  private dirty = false;
  private priceMoved = false;
  private lastSave = 0;
  private firstTick = 0;
  private mis: Record<string, number> | null = null; // Zerodha's intraday leverage per stock; null = not known (yet)
  private d: MDeps;
  private cfgFn: () => MCfg;
  private brokerFree: { at: number; v: number } | null = null;
  private manual = { at: 0, syms: new Set<string>() }; // symbols with a position at the broker that no bot opened (you, by hand)
  private ordersAt = 0;
  private liveBusy = false;
  private flattenSeen = 0;
  readonly name: string;
  constructor(name: string, d: MDeps, cfgFn: () => MCfg = mcfg) { this.name = name; this.d = d; this.cfgFn = cfgFn; }

  // ---------- bookkeeping ----------
  private date() { return istParts(this.d.now()).date; }
  private file(n: string) { return path.join(this.d.dir(), n); }
  log(type: string, msg: string, symbol?: string) {
    mkdirSync(this.d.dir(), { recursive: true });
    appendFileSync(this.file(`activity-${this.date()}.jsonl`), JSON.stringify({ t: this.d.now().toISOString(), type, msg, symbol }) + "\n");
  }
  private journal(row: Record<string, unknown>) {
    mkdirSync(this.d.dir(), { recursive: true });
    appendFileSync(this.file(`signals-${this.date()}.jsonl`), JSON.stringify({ t: this.d.now().toISOString(), ...row }) + "\n");
  }
  private ensureDay() {
    const date = this.date();
    if (this.st?.date === date) return;
    try { this.st = JSON.parse(readFileSync(this.file(`trader-${date}.json`), "utf8")); if (this.st.engine !== "momentum") throw new Error("other"); }
    catch { this.st = { date, engine: "momentum", positions: [], trades: [], entries: {}, lastExit: {} }; }
    this.live.clear(); this.firstTick = 0; this.mis = null;
    for (const p of this.st.positions) if (p.live) this.hold(p.symbol, true); // after a restart: real positions still count as ours
  }
  save() { if (!this.st) return; mkdirSync(this.d.dir(), { recursive: true }); writeFileSync(this.file(`trader-${this.st.date}.json`), JSON.stringify(this.st)); this.dirty = false; this.priceMoved = false; this.lastSave = Date.now(); }
  state() { this.ensureDay(); return this.st; }
  setUniverse(list: MStock[]) { this.uni = new Map(list.map((s) => [s.token, s])); }
  setMis(m: Record<string, number>) { this.ensureDay(); this.mis = m; }
  openTokens() { this.ensureDay(); return this.st.positions.map((p) => p.token); }

  private realised() { return this.st.trades.reduce((a, t) => a + t.pnl, 0); }
  /** The operator's setting for this bot. Engines built without one (tests, old callers) paper trade with the env budget. */
  private ctl(cfg: MCfg): MCtl { return this.d.ctl?.() ?? { mode: "paper", budget: cfg.capital, maxLoss: 0 }; }
  /** Buying power left for a new position: (today's budget + that mode's realised P&L) x leverage, minus what open positions of that mode use. */
  private allocation(cfg: MCfg, live: boolean) {
    const realised = this.st.trades.filter((t) => !!t.live === live).reduce((a, t) => a + t.pnl, 0);
    const power = Math.max(0, this.ctl(cfg).budget + realised) * cfg.leverage;
    const used = this.st.positions.filter((p) => !!p.live === live).reduce((a, p) => a + p.alloc, 0);
    return Math.min(power / cfg.maxPositions, power - used);
  }
  private hold(sym: string, on: boolean) {
    let set = heldLive.get(sym);
    if (on) { if (!set) heldLive.set(sym, (set = new Set())); set.add(this.name); }
    else if (set) { set.delete(this.name); if (!set.size) heldLive.delete(sym); }
  }

  // ---------- every tick ----------
  onTicks(ticks: Tick[]) {
    this.ensureDay();
    const cfg = this.cfgFn();
    const now = this.d.now().getTime();
    const mins = istParts(new Date(now)).minutes;
    const market = mins >= 9 * 60 + 15 && mins < 15 * 60 + 30;
    for (const t of ticks) {
      if (!t.last) continue;
      const lv = this.track(t, now, cfg);
      if (!market) continue;
      const pos = this.st.positions.find((p) => p.token === t.token);
      if (pos) this.manage(pos, t, mins, cfg);
      else if (cfg.gapMinPct <= 0 && this.ctl(cfg).mode !== "off") this.consider(t, lv, now, mins, cfg);
    }
    if (cfg.gapMinPct > 0 && market && this.ctl(cfg).mode !== "off") this.gapFade(now, cfg);
    if (this.dirty || (this.priceMoved && Date.now() - this.lastSave > 3000)) this.save();
  }

  /** Rolling one-minute trade flow: volume since the previous tick, classed by whether it traded at the offer or the bid. */
  private track(t: Tick, now: number, cfg: MCfg): Live {
    let lv = this.live.get(t.token);
    if (!lv) { lv = { tick: t, at: now, win: [], okSince: {}, hist: [] }; this.live.set(t.token, lv); }
    const prev = lv.tick;
    if (lv.prevVol !== undefined && t.volume > lv.prevVol) {
      // Aggressor: compare with the quote BEFORE this trade when we have it (a buy lifts the old offer).
      const ask = prev.ask || t.ask, bid = prev.bid || t.bid;
      const side = ask > 0 && t.last >= ask ? 1 : bid > 0 && t.last <= bid ? -1 : t.last > prev.last ? 1 : t.last < prev.last ? -1 : 0;
      lv.win.push({ t: now, qty: t.volume - lv.prevVol, px: t.last, side });
    }
    lv.prevVol = t.volume; lv.tick = t; lv.at = now;
    if (cfg.rise5Pct > 0) { // one price every 10 seconds, the last 5 minutes
      if (!lv.hist.length || now - lv.hist[lv.hist.length - 1].t >= 10_000) lv.hist.push({ t: now, px: t.last });
      while (lv.hist.length > 1 && lv.hist[1].t <= now - 300_000) lv.hist.shift();
    }
    const cut = now - cfg.flowWindowSec * 1000;
    while (lv.win.length && lv.win[0].t < cut) lv.win.shift();
    return lv;
  }

  private flow(lv: Live) {
    let buy = 0, sell = 0, value = 0;
    for (const w of lv.win) { value += w.qty * w.px; if (w.side > 0) buy += w.qty; else if (w.side < 0) sell += w.qty; }
    return { buy, sell, value };
  }

  /** Every condition of the entry rules, for one side. Returns the first failure, or null when all pass. */
  private signal(t: Tick, lv: Live, side: MSide, cfg: MCfg): { fail: string | null; why: string; mover?: boolean; fails?: string[] } {
    const s = this.uni.get(t.token);
    const prevClose = t.prevClose || s?.prevClose || 0;
    if (!s || prevClose <= 0) return { fail: "not in the stock list", why: "" };
    const chg = ((t.last - prevClose) / prevClose) * 100;
    const f = this.flow(lv);
    const L = side === "long";
    const book = L ? t.totBuy / Math.max(1, t.totSell) : t.totSell / Math.max(1, t.totBuy);
    const fl = L ? f.buy / Math.max(1, f.sell) : f.sell / Math.max(1, f.buy);
    const room = L ? ((s.upperCircuit - t.last) / t.last) * 100 : ((t.last - s.lowerCircuit) / t.last) * 100;
    const ext = L ? t.dayHigh || t.last : t.dayLow || t.last;
    const nearExt = L ? t.last >= ext * (1 - cfg.nearExtremePct / 100) : t.last <= ext * (1 + cfg.nearExtremePct / 100);
    const checks: [boolean, string][] = L
      ? [[chg >= cfg.longMinChg && chg <= cfg.longMaxChg, `up ${r2(chg)}%`]]
      : [[-chg >= cfg.shortMinDrop && -chg <= cfg.shortMaxDrop, `down ${r2(-chg)}%`]];
    const dayValue = t.volume * (t.atp || t.last);
    if (cfg.burstPct > 0) {
      const ref = lv.win[0]?.px ?? t.last; // price at the first trade of the last minute
      const mom = ((t.last - ref) / ref) * 100 * (L ? 1 : -1);
      const minsOpen = Math.max(1, istParts(new Date(lv.at)).minutes - (9 * 60 + 15));
      const winQty = lv.win.reduce((a, w) => a + w.qty, 0), avgMin = t.volume / minsOpen;
      checks.push([mom >= cfg.burstPct && winQty >= cfg.burstVolX * avgMin, `jumped ${r2(mom)}% in the last minute on ${r2(winQty / Math.max(1, avgMin))}x the day's volume per minute`]);
    }
    if (cfg.rise5Pct > 0) {
      const old = lv.hist[0], known = !!old && lv.at - old.t >= 270_000;
      const mv = known ? ((t.last - old.px) / old.px) * 100 * (L ? 1 : -1) : 0;
      checks.push([known && mv >= cfg.rise5Pct, known ? `${L ? "up" : "down"} another ${r2(mv)}% in 5 minutes` : "less than 5 minutes of prices seen"]);
    }
    checks.push(
      [dayValue >= cfg.minDayValue, `₹${r2(dayValue / 1e7)} Cr traded today`],
      [!s.upperCircuit || !s.lowerCircuit || room >= cfg.minCircuitRoom, `${r2(room)}% from the ${L ? "upper" : "lower"} circuit`],
      [book >= cfg.bookRatio, `book ${r2(book)}x ${L ? "buyers" : "sellers"}`],
      [fl >= cfg.flowRatio && f.value >= cfg.minFlowValue, `last minute ${r2(fl)}x ${L ? "buying" : "selling"}, ₹${r2(f.value / 1e5)} lakh traded`],
      [cfg.burstPct > 0 || nearExt, `${L ? "at the day high" : "at the day low"} ${ext}`],
      [t.atp > 0 && (L ? t.last > t.atp : t.last < t.atp), `${L ? "above" : "below"} the day's average price ${t.atp}`],
    );
    const bad = checks.find((c) => !c[0]);
    return { fail: bad ? bad[1] : null, why: checks.map((c) => c[1]).join(", "), mover: checks[0][0], fails: checks.filter((c) => !c[0]).map((c) => c[1]) };
  }

  private consider(t: Tick, lv: Live, now: number, mins: number, cfg: MCfg) {
    const sides: MSide[] = [];
    if (cfg.longs) sides.push("long");
    if (cfg.shorts) sides.push("short");
    for (const side of sides) {
      const sig = this.signal(t, lv, side, cfg);
      if (sig.fail) {
        delete lv.okSince[side];
        // A big mover we did not take: write down every check it failed, at most once per 5 minutes per stock and side.
        if (sig.mover && mins >= cfg.entryFrom && mins < cfg.entryTo && now - (lv.missAt?.[side] ?? 0) >= 300_000) {
          (lv.missAt ??= {})[side] = now;
          this.journal({ kind: "miss", strategy: this.name, symbol: this.uni.get(t.token)?.symbol, side, at: hhmm(mins), failed: sig.fails, why: sig.why });
        }
        continue;
      }
      lv.okSince[side] ??= now;
      if (now - lv.okSince[side]! < cfg.confirmSec * 1000) continue;
      this.tryEnter(t, side, mins, now, cfg, sig.why);
      delete lv.okSince[side];
      return;
    }
  }

  /** Gap fade: one look at the whole market at gapAt. Entry at the bid, so the real spread is paid in paper too. */
  private gapFade(now: number, cfg: MCfg) {
    this.firstTick ||= now;
    if (this.st.gapDone) return;
    const p = istParts(new Date(now)), late = (p.minutes - cfg.gapAt) * 60 + Math.floor((now / 1000) % 60);
    if (late < 0 || now - this.firstTick < 10_000) return; // after connecting, give every stock time to send its first price
    this.st.gapDone = true; this.dirty = true;
    if (late > cfg.gapLateSec) { this.log("warn", `Price feed started too late for the ${hhmm(cfg.gapAt)} gap trades (${Math.round(late / 60)} min late): no trades today. Log in to Zerodha before 09:15.`); return; }
    const picks: { t: Tick; gap: number; value: number; why: string }[] = [];
    for (const [token, lv] of this.live) {
      const t = lv.tick, s = this.uni.get(token), open = t.dayOpen ?? 0, prev = t.prevClose || s?.prevClose || 0;
      if (!s || !open || !prev || !t.bid || now - lv.at > cfg.staleSec * 1000) continue;
      const gap = (open / prev - 1) * 100, value = t.volume * (t.atp || t.last);
      if (gap < cfg.gapMinPct || gap > cfg.gapMaxPct || t.last >= open || value < cfg.gapMinValue || prev < cfg.minPrice || prev > cfg.maxPrice) continue;
      picks.push({ t, gap, value, why: `opened ${r2(gap)}% up at ${open}, now ${r2((1 - t.last / open) * 100)}% below the open, ₹${r2(value / 1e7)} Cr traded, bid/offer gap ${r2(((t.ask - t.bid) / t.bid) * 100)}%` });
    }
    picks.sort((a, b) => b.value - a.value);
    this.log("info", `${hhmm(p.minutes)} gap check: ${picks.length} stock(s) opened ${cfg.gapMinPct}%+ up and are falling${picks.length ? `: ${picks.map((x) => this.uni.get(x.t.token)!.symbol).join(", ")}` : ""}`);
    for (const x of picks) this.tryEnter(x.t, "short", p.minutes, now, cfg, x.why);
  }

  private tryEnter(t: Tick, side: MSide, mins: number, now: number, cfg: MCfg, why: string) {
    const s = this.uni.get(t.token)!;
    const skip = (reason: string) => this.journal({ kind: "skip", strategy: this.name, symbol: s.symbol, side, reason, why });
    if (mins < cfg.entryFrom || mins >= cfg.entryTo) return; // quietly: outside entry hours
    const c = this.ctl(cfg);
    if (c.mode === "off") return; // quietly: you switched this bot off
    const live = c.mode === "live";
    if (this.st.stopped) return skip(this.st.stopped);
    if (live && this.st.liveLossAt) return skip(this.st.liveStopped ?? "real-money loss limit reached today"); // paper is not blocked: after the limit the bot carries on as paper
    if (live && !this.d.broker) return skip("this server has no broker connection for real orders");
    if (live && !this.d.broker!.token()) return skip("not logged in to Zerodha");
    if (live && this.manual.syms.has(s.symbol)) return skip("you hold this stock at Zerodha by hand; the bot leaves it alone");
    if (this.st.positions.length >= cfg.maxPositions) return skip(`${cfg.maxPositions} positions already open`);
    if (cfg.maxTradesPerDay > 0 && Object.values(this.st.entries).reduce((x, y) => x + y, 0) >= cfg.maxTradesPerDay) return skip(`already took ${cfg.maxTradesPerDay} trades today`);
    if ((this.st.entries[s.symbol] ?? 0) >= cfg.maxEntriesPerStock) return skip(`already traded ${cfg.maxEntriesPerStock} times today`);
    const last = this.st.lastExit[s.symbol];
    if (last && now - last < cfg.cooldownMin * 60_000) return skip(`closed less than ${cfg.cooldownMin} min ago`);
    const lev = this.mis?.[s.symbol];
    if (this.mis && !((lev ?? 0) > 1.05)) return skip("Zerodha does not allow intraday (MIS) trading in this stock");
    if (live && !this.mis) return skip("not yet known which stocks allow intraday trading; real orders wait for that");
    const L = side === "long";
    const quote = L ? t.ask || t.last : t.bid || t.last;
    const tick = s.tick || 0.05;
    // Real orders are limit orders priced a little THROUGH the quote, so they fill like a market order but can never run away.
    let px = quote;
    if (live) {
      px = L ? tickCeil(quote * (1 + ENTRY_BUF), tick) : tickFloor(quote * (1 - ENTRY_BUF), tick);
      px = L ? Math.min(px, s.upperCircuit || px) : Math.max(px, s.lowerCircuit || px);
    }
    const alloc = this.allocation(cfg, live) * Math.min(1, (lev ?? cfg.leverage) / cfg.leverage); // less leverage = a smaller trade for the same cash
    const qty = Math.floor(alloc / px);
    if (qty < 1) return skip(`not enough buying power (₹${r2(alloc)})`);
    const p: MPos = { symbol: s.symbol, token: t.token, side, qty, entry: quote, best: quote, stop: 0, fillT: now, why, alloc: r2(qty * quote) };
    if (live) Object.assign(p, { live: true, state: "entering", origQty: qty, limit: px });
    const stop = p.stop = this.stopOf(p, cfg);
    this.st.positions.push(p);
    this.st.entries[s.symbol] = (this.st.entries[s.symbol] ?? 0) + 1;
    this.dirty = true;
    if (live) {
      this.hold(s.symbol, true);
      this.log("info", `LIVE ${L ? "buy" : "short"} order ${s.symbol} ${qty} @ limit ${px} (≈₹${p.alloc}) — ${why}`, s.symbol);
      void this.placeEntry(p, px, s.symbol).catch((e) => this.log("error", `${s.symbol}: ${(e as Error).message}`, s.symbol));
      return;
    }
    this.log("entry", `paper ${L ? "BUY" : "SHORT (sell first)"} ${qty} ${s.symbol} @ ${px} (₹${p.alloc}) · first stop ${stop} (${cfg.stopPct}%), then ${cfg.trailPct}% off the best price — ${why}`, s.symbol);
    this.journal({ kind: "entry", strategy: this.name, symbol: s.symbol, side, qty, entry: px, stop, at: hhmm(mins), why, totBuy: t.totBuy, totSell: t.totSell, atp: t.atp, dayHigh: t.dayHigh, dayLow: t.dayLow, prevClose: t.prevClose });
  }

  /** Trail % in force: tighter once the trade has been well in profit. */
  private trailOf(p: MPos, cfg: MCfg) {
    const bestGain = ((p.side === "long" ? p.best - p.entry : p.entry - p.best) / p.entry) * 100;
    return cfg.tightAfterPct > 0 && bestGain >= cfg.tightAfterPct ? Math.min(cfg.trailPct, cfg.tightTrailPct) : cfg.trailPct;
  }
  /** The tighter of: the first stop (stopPct from the entry) and the trail (from the best price since entry). */
  private stopOf(p: MPos, cfg: MCfg) {
    const tr = this.trailOf(p, cfg);
    return p.side === "long"
      ? r2(Math.max(p.entry * (1 - cfg.stopPct / 100), p.best * (1 - tr / 100)))
      : r2(Math.min(p.entry * (1 + cfg.stopPct / 100), p.best * (1 + tr / 100)));
  }

  /** Trailing exit (2% from the best price since entry), circuit exit, time exit. Paper fill at the bid (long) / offer (short). */
  private manage(p: MPos, t: Tick, mins: number, cfg: MCfg) {
    const L = p.side === "long";
    const s = this.uni.get(p.token);
    if (p.live && p.state !== "open") { if (p.last !== t.last) { p.last = t.last; this.priceMoved = true; } return; } // order not filled yet / exit already sent
    if (p.wantExit) return; // exit decided; the order is being worked
    const before = p.best;
    p.best = L ? Math.max(p.best, t.last) : Math.min(p.best, t.last);
    if (p.last !== t.last) { p.last = t.last; this.priceMoved = true; }
    p.stop = this.stopOf(p, cfg);
    if (p.best !== before) this.dirty = true;
    const exitPx = L ? t.bid || t.last : t.ask || t.last;
    const openGross = (L ? exitPx - p.entry : p.entry - exitPx) * p.qty;
    if (cfg.maxLossRs > 0 && openGross <= -cfg.maxLossRs)
      return this.exit(p, exitPx, `loss limit: ₹${r2(-openGross)} down (limit ₹${cfg.maxLossRs} per trade)`);
    if (L ? t.last <= p.stop : t.last >= p.stop) {
      const move = r2(((L ? p.best - t.last : t.last - p.best) / p.best) * 100);
      const fromEntry = r2(((L ? p.entry - t.last : t.last - p.entry) / p.entry) * 100);
      const tr = this.trailOf(p, cfg);
      const trailing = L ? p.best * (1 - tr / 100) >= p.entry * (1 - cfg.stopPct / 100) : p.best * (1 + tr / 100) <= p.entry * (1 + cfg.stopPct / 100);
      return this.exit(p, exitPx, trailing
        ? `${L ? "fell" : "rose"} ${move}% from the ${L ? "high" : "low"} ${p.best} since entry`
        : `first stop: ${fromEntry}% against the ${L ? "buy" : "sell"} price ${p.entry}`);
    }
    if (s && (L ? s.upperCircuit > 0 && t.last >= s.upperCircuit * (1 - cfg.circuitExitPct / 100) : s.lowerCircuit > 0 && t.last <= s.lowerCircuit * (1 + cfg.circuitExitPct / 100)))
      return this.exit(p, exitPx, `near the ${L ? "upper" : "lower"} circuit ${L ? s.upperCircuit : s.lowerCircuit}`);
    const heldMin = (this.d.now().getTime() - p.fillT) / 60_000;
    const gainPct = ((L ? t.last - p.entry : p.entry - t.last) / p.entry) * 100;
    if (cfg.timeStopMin > 0 && heldMin >= cfg.timeStopMin && gainPct < cfg.timeStopGainPct)
      return this.exit(p, exitPx, `no real progress after ${cfg.timeStopMin} min (${r2(gainPct)}%, needs +${cfg.timeStopGainPct}%)`);
    if (mins >= cfg.squareOff) return this.exit(p, exitPx, `square-off ${hhmm(cfg.squareOff)}`);
  }

  /** Paper: closes the trade now. Live: only records the decision; syncLive() sends the order and closes the trade when it is filled. */
  private exit(p: MPos, price: number, reason: string) {
    if (!p.live) return this.close(p, price, reason);
    if (!p.wantExit) { p.wantExit = reason; this.dirty = true; this.log("info", `${p.symbol}: exit decided (${reason}); sending the order`, p.symbol); }
  }

  private close(p: MPos, price: number, reason: string) {
    const L = p.side === "long";
    const now = this.d.now();
    const qty = p.live ? p.origQty ?? p.qty : p.qty;
    const buyV = L ? p.entry * qty : price * qty, sellV = L ? price * qty : p.entry * qty;
    const gross = sellV - buyV, fee = fees(buyV, sellV);
    const t: Trade & { side: MSide } = {
      whyBuy: p.why, whySell: reason, held: Math.round((now.getTime() - p.fillT) / 60000), symbol: p.symbol, live: !!p.live, qty,
      entry: p.entry, exit: r2(price), reason, pnl: r2(gross - fee), fees: r2(fee), entryT: new Date(p.fillT).toISOString(), exitT: now.toISOString(), side: p.side,
    };
    this.st.trades.push(t);
    this.st.positions = this.st.positions.filter((x) => x !== p);
    if (p.live) this.hold(p.symbol, false);
    this.st.lastExit[p.symbol] = now.getTime();
    const cfg = this.cfgFn();
    if (cfg.dayLoss > 0 && !this.st.stopped && this.realised() <= -cfg.dayLoss) {
      this.st.stopped = `day loss ₹${r2(-this.realised())} reached the ₹${cfg.dayLoss} limit: no new trades today`;
      this.log("warn", this.st.stopped);
    }
    this.dirty = true;
    this.log("exit", `${p.live ? "LIVE" : "paper"} CLOSED ${L ? "" : "SHORT "}${p.symbol}: ${qty} @ ${r2(price)} vs ${L ? "buy" : "sell"} ${p.entry} (${r2(((L ? price - p.entry : p.entry - price) / p.entry) * 100)}%) · net ₹${t.pnl} (charges ₹${t.fees}) · held ${t.held} min — ${reason}`, p.symbol);
    this.journal({ kind: "exit", strategy: this.name, symbol: p.symbol, side: p.side, live: !!p.live, qty, entry: p.entry, exit: t.exit, best: p.best, gross: r2(gross), fees: t.fees, net: t.pnl, held: t.held, reason });
    this.d.persist?.trade({ ...t, date: this.st.date }).catch((e) => console.error("db trade:", (e as Error).message));
  }

  /** Once a second: your flatten button, the live loss limit, the 15:10 square-off (even for a stock that stopped ticking). */
  poll() {
    this.ensureDay();
    const cfg = this.cfgFn();
    const now = this.d.now().getTime();
    const mins = istParts(new Date(now)).minutes;
    const c = this.ctl(cfg);
    const pxOf = (p: MPos) => { const t = this.live.get(p.token)?.tick; return t ? (p.side === "long" ? t.bid || t.last : t.ask || t.last) : p.entry; };
    if (c.flattenAt && c.flattenAt > this.flattenSeen) {
      this.flattenSeen = c.flattenAt;
      if (now - c.flattenAt < 120_000 && this.st.positions.length) { // a click from just now, not an old one read after a restart
        this.log("warn", `Square-off pressed: closing ${this.st.positions.length} open position(s)`);
        for (const p of [...this.st.positions]) this.exit(p, pxOf(p), "closed by you (square-off button)");
      }
    }
    this.checkLiveLoss(c);
    this.checkProfitLock(cfg, c, pxOf);
    this.switchToPaper(now);
    if (mins >= cfg.squareOff) {
      for (const p of [...this.st.positions]) {
        const t = this.live.get(p.token)?.tick;
        this.exit(p, pxOf(p), `square-off ${hhmm(cfg.squareOff)}${t ? "" : " (no price seen; closed at the entry price)"}`);
      }
    }
    if (this.dirty) this.save();
  }

  /**
   * Keep what the day has made: once the day's P&L (closed + open, after charges) has reached profitLockPct % of the budget and then falls
   * back to profitKeepPct % of its peak, close everything and take no more trades today (real and paper alike). A 40-day replay (Nov 2 -
   * Dec 29) lost far less with this rule than without it, but was still negative, so it limits giving back a good morning, it is not an edge.
   */
  private checkProfitLock(cfg: MCfg, c: MCtl, pxOf: (p: MPos) => number) {
    const s = this.st;
    if (!(cfg.profitLockPct > 0) || s.stopped || c.mode === "off" || !(c.budget > 0)) return;
    const closed = s.trades.reduce((a, t) => a + t.pnl, 0);
    const open = s.positions.filter((p) => p.state !== "entering").reduce((a, p) => {
      const px = p.last ?? pxOf(p), L = p.side === "long", bV = L ? p.entry * p.qty : px * p.qty, sV = L ? px * p.qty : p.entry * p.qty;
      return a + (sV - bV) - fees(bV, sV);
    }, 0);
    const day = closed + open;
    if (day > (s.dayPeak ?? 0)) { s.dayPeak = r2(day); this.dirty = true; }
    const lockAt = (c.budget * cfg.profitLockPct) / 100, peak = s.dayPeak ?? 0;
    if (peak < lockAt || day > (peak * cfg.profitKeepPct) / 100) return;
    s.stopped = `profit lock: the day peaked at ₹${r2(peak)} and is now ₹${r2(day)} (below ${cfg.profitKeepPct}% of the peak): everything is closed and there are no new trades today`;
    this.dirty = true;
    this.log("risk", s.stopped);
    for (const p of [...s.positions]) this.exit(p, pxOf(p), "profit lock: kept what the day made");
  }

  /** The day's real loss (closed + open) reached your limit: sell everything real and take no more trades today. */
  private checkLiveLoss(c: MCtl) {
    if (!(c.maxLoss > 0) || this.st.liveStopped) return;
    const closed = this.st.trades.filter((t) => t.live).reduce((a, t) => a + t.pnl, 0);
    const open = this.st.positions.filter((p) => p.live && p.state !== "entering")
      .reduce((a, p) => a + (p.side === "long" ? (p.last ?? p.entry) - p.entry : p.entry - (p.last ?? p.entry)) * p.qty, 0);
    if (closed + open > -c.maxLoss) return;
    this.st.liveStopped = `real-money loss limit reached (${r2(closed + open)} against a limit of −₹${c.maxLoss}): everything real is being sold, then this bot carries on as paper with the same budget`;
    this.st.liveLossAt = this.d.now().getTime();
    this.dirty = true;
    this.log("risk", this.st.liveStopped);
    for (const p of this.st.positions) if (p.live) this.exit(p, p.last ?? p.entry, "daily loss limit reached");
  }

  /** After the loss limit: once every real position is closed and a minute has passed, save "paper" as this bot's mode (same budget). */
  private switchToPaper(now: number) {
    const s = this.st;
    if (!s.liveLossAt || s.liveSwitched || now - s.liveLossAt < 60_000 || s.positions.some((p) => p.live)) return;
    s.liveSwitched = true;
    this.dirty = true;
    try { this.d.toPaper?.(); } catch (e) { this.log("error", `could not switch to paper: ${(e as Error).message}`); }
    this.log("risk", "Real money is now OFF for this bot. It carries on as paper with the same budget; switch real money on again yourself if you want it.");
  }

  // ======================= REAL ORDERS (only for positions with live = true) =======================
  private exitTx(p: MPos) { return p.side === "long" ? "SELL" : "BUY"; }
  private tickOf(p: MPos) { return this.uni.get(p.token)?.tick || 0.05; }
  /** Where the position could be closed right now: the bid for a long, the offer for a short. */
  private quoteOf(p: MPos) { const t = this.live.get(p.token)?.tick; return t ? (p.side === "long" ? t.bid || t.last : t.ask || t.last) : p.last ?? p.entry; }
  /** A limit price a little through the quote, so it fills at once but can never run away; wider on every retry. Kept inside the circuit limits. */
  private through(p: MPos, quote: number, attempt: number) {
    const s = this.uni.get(p.token), tk = this.tickOf(p), x = EXIT_BUF + EXIT_STEP * attempt;
    if (p.side === "long") { const v = tickFloor(quote * (1 - x), tk); return s?.lowerCircuit ? Math.max(v, s.lowerCircuit) : v; }
    const v = tickCeil(quote * (1 + x), tk);
    return s?.upperCircuit ? Math.min(v, s.upperCircuit) : v;
  }
  private slParams(p: MPos, trigger: number, qty: number) {
    const tk = this.tickOf(p);
    return { order_type: "SL", trigger_price: trigger, price: p.side === "long" ? tickFloor(trigger * 0.993, tk) : tickCeil(trigger * 1.007, tk), quantity: qty };
  }
  private slTrigger(p: MPos) { return p.side === "long" ? tickFloor(p.stop, this.tickOf(p)) : tickCeil(p.stop, this.tickOf(p)); }
  private base(p: MPos) { return { exchange: "NSE", tradingsymbol: p.symbol, product: "MIS", validity: "DAY", tag: TAG }; }
  private known() { const k = new Set<string>(); for (const p of this.st.positions) for (const id of [p.entryOrderId, p.slId, p.exitId]) if (id) k.add(id); return k; }
  private drop(p: MPos, why: string) {
    this.st.positions = this.st.positions.filter((x) => x !== p);
    this.hold(p.symbol, false);
    this.st.entries[p.symbol] = Math.max(0, (this.st.entries[p.symbol] ?? 1) - 1);
    this.dirty = true;
    this.log("warn", `LIVE ${p.symbol}: no position taken — ${why}`, p.symbol);
    this.journal({ kind: "skip", strategy: this.name, symbol: p.symbol, side: p.side, live: true, reason: why });
  }
  private async freeCash(token: string): Promise<number | null> {
    const b = this.d.broker!;
    if (!b.liveBalance) return null;
    if (this.brokerFree && Date.now() - this.brokerFree.at < 3000) return this.brokerFree.v;
    try { const v = await b.liveBalance(token); this.brokerFree = { at: Date.now(), v }; return v; } catch { return null; }
  }

  /** Margin check, then the entry order. Failing here means nothing was bought. */
  private async placeEntry(p: MPos, limit: number, _sym: string) {
    const b = this.d.broker!, token = b.token(), L = p.side === "long";
    if (!token) return this.drop(p, "not logged in to Zerodha");
    try {
      if (b.orderMargin) {
        const mg = await b.orderMargin(token, { symbol: p.symbol, qty: p.qty, price: limit, side: L ? "BUY" : "SELL" });
        if (!(mg.leverage > 1)) return this.drop(p, `intraday ${L ? "buying" : "short selling"} not allowed in this stock (leverage ${mg.leverage}x)`);
        const free = await this.freeCash(token);
        if (free !== null && mg.total > free) {
          const q = Math.floor(p.qty * (free / mg.total) * 0.95);
          if (q < 1) return this.drop(p, `needs ₹${r2(mg.total)} margin, only ₹${r2(free)} free at Zerodha`);
          p.qty = q; p.origQty = q; p.alloc = r2(q * p.entry);
        }
      }
    } catch (e) { return this.drop(p, `margin check failed: ${(e as Error).message.slice(0, 100)}`); }
    if (!this.st.positions.includes(p) || p.wantExit) return this.drop(p, p.wantExit ?? "cancelled before the order was sent");
    try {
      p.entryOrderId = await b.place(token, { ...this.base(p), transaction_type: L ? "BUY" : "SELL", order_type: "LIMIT", price: limit, quantity: p.qty });
      p.fillT = this.d.now().getTime();
      this.dirty = true;
    } catch (e) {
      p.unsure = true; p.fillT = this.d.now().getTime(); this.dirty = true;
      this.log("error", `${L ? "Buy" : "Short"} order for ${p.symbol} failed: ${(e as Error).message}. Checking Zerodha in case it was taken anyway.`, p.symbol);
    }
  }

  /** The entry order filled: this is now a real position. Put the stop at the exchange. */
  private async becomeOpen(p: MPos, avg: number, qty: number) {
    const cfg = this.cfgFn(), L = p.side === "long";
    p.entry = avg; p.qty = qty; p.origQty = qty; p.alloc = r2(qty * avg); p.best = avg; p.state = "open"; p.exitQty = 0; p.exitValue = 0;
    p.fillT = this.d.now().getTime();
    p.stop = this.stopOf(p, cfg);
    this.dirty = true;
    this.log("entry", `LIVE ${L ? "BOUGHT" : "SHORTED"} ${qty} ${p.symbol} @ ${avg} (₹${p.alloc}) · first stop ${p.stop} (${cfg.stopPct}%), then ${cfg.trailPct}% off the best price — ${p.why}`, p.symbol);
    this.journal({ kind: "entry", strategy: this.name, symbol: p.symbol, side: p.side, live: true, qty, entry: avg, stop: p.stop, why: p.why });
    if (!p.wantExit) await this.placeStop(p);
  }

  private async placeStop(p: MPos) {
    const b = this.d.broker!, token = b.token(); if (!token) return;
    const trigger = this.slTrigger(p), last = p.last ?? p.entry;
    if (p.side === "long" ? trigger >= last : trigger <= last) { p.wantExit = "price was already beyond the stop"; return; }
    try {
      p.slId = await b.place(token, { ...this.base(p), transaction_type: this.exitTx(p), ...this.slParams(p, trigger, p.qty) });
      p.slTrigger = trigger; p.slAt = this.d.now().getTime(); this.dirty = true;
    } catch (e) {
      p.slFails = (p.slFails ?? 0) + 1; this.dirty = true;
      this.log("warn", `Could not place the exchange stop for ${p.symbol}: ${(e as Error).message}. The software stop is active (try ${p.slFails}/5).`, p.symbol);
    }
  }

  private finishExit(p: MPos, qty: number, price: number, reason: string) {
    p.exitQty = (p.exitQty ?? 0) + qty; p.exitValue = (p.exitValue ?? 0) + qty * price; p.qty -= qty; this.dirty = true;
    if (p.qty > 0) { this.log("exit", `LIVE ${p.symbol}: ${qty} sold/covered @ ${r2(price)} (${reason}); ${p.qty} still open`, p.symbol); return; }
    this.close(p, p.exitValue / Math.max(1, p.exitQty), reason);
  }

  /** Every second: read Zerodha's order book and move each real position forward (fills, trailing stop, exits). Safe to call often. */
  async syncLive() {
    const b = this.d.broker;
    if (!b || this.liveBusy) return;
    this.ensureDay();
    const cfg = this.cfgFn(), c = this.ctl(cfg), now = this.d.now().getTime();
    const mine = this.st.positions.filter((p) => p.live);
    if (!mine.length && c.mode !== "live") return;
    const token = b.token();
    if (!token) return;
    this.liveBusy = true;
    try {
      if (b.brokerPositions && now - this.manual.at > 15_000) { // positions you hold by hand: the bot must not trade those stocks
        this.manual.at = now;
        try {
          const bp = await b.brokerPositions(token);
          this.manual.syms = new Set(bp.filter((x) => x.product === "MIS" && x.quantity !== 0 && !heldLive.has(x.tradingsymbol)).map((x) => x.tradingsymbol));
        } catch { /* keep the last list */ }
      }
      if (!mine.length || now - this.ordersAt < 900) return;
      this.ordersAt = now;
      const orders = await b.orders(token);
      const byId = new Map(orders.map((o) => [o.order_id, o]));
      for (const p of mine) {
        if (!this.st.positions.includes(p)) continue;
        try { await this.syncOne(p, byId, orders, token, now); }
        catch (e) { this.log("error", `${p.symbol}: ${(e as Error).message} (other positions unaffected)`, p.symbol); }
      }
      if (this.dirty) this.save();
    } finally { this.liveBusy = false; }
  }

  private async syncOne(p: MPos, byId: Map<string, Order>, orders: Order[], token: string, now: number) {
    const b = this.d.broker!, L = p.side === "long";
    if (p.state === "entering") {
      if (!p.entryOrderId) {
        if (!p.unsure) return; // the margin check is still running
        const known = this.known();
        const o = orders.find((x) => x.tradingsymbol === p.symbol && x.transaction_type === (L ? "BUY" : "SELL") && x.tag === TAG && x.quantity === p.qty && orderMs(x.order_timestamp) >= p.fillT - 60_000 && !known.has(x.order_id));
        if (o) { p.entryOrderId = o.order_id; p.unsure = false; this.log("warn", `${p.symbol}: found the entry order at Zerodha (${o.order_id}) although the reply was lost`, p.symbol); }
        else if (now - p.fillT > 20_000) this.drop(p, "the order was not accepted by Zerodha");
        return;
      }
      const o = byId.get(p.entryOrderId);
      if (!o) { if (now - p.fillT > 30_000) this.drop(p, "the order was not found in Zerodha's order book (check Zerodha for a stray position)"); return; }
      if (o.status === "COMPLETE" || (DEAD(o.status) && o.filled_quantity > 0)) { await this.becomeOpen(p, o.average_price, o.filled_quantity); return; }
      if (DEAD(o.status)) return this.drop(p, `Zerodha ${o.status.toLowerCase()} the order${o.status_message ? `: ${o.status_message}` : ""}`);
      if ((now - p.fillT > ENTRY_WAIT_MS || p.wantExit) && !p.cancelSent) {
        try { await b.cancel(token, o.order_id); p.cancelSent = true; this.log("info", `${p.symbol}: entry not filled in ${ENTRY_WAIT_MS / 1000}s, cancelled (any part filled is kept)`, p.symbol); }
        catch (e) { this.log("warn", `${p.symbol}: could not cancel the entry (${(e as Error).message})`, p.symbol); }
      }
      return;
    }
    // ---- open / exiting ----
    if (p.slId) {
      const sl = byId.get(p.slId);
      if (sl?.status === "COMPLETE") {
        p.slId = undefined;
        this.finishExit(p, Math.min(p.qty, sl.filled_quantity || p.qty), sl.average_price, `stop-loss hit at the exchange (trigger ${p.slTrigger})`);
        if (!this.st.positions.includes(p)) return;
      } else if (sl && DEAD(sl.status)) { p.slId = undefined; this.log("warn", `${p.symbol}: the stop order was ${sl.status.toLowerCase()}; the software stop is active`, p.symbol); }
    }
    if (p.exitId) {
      const ex = byId.get(p.exitId);
      if (!ex) return;
      if (ex.status === "COMPLETE" || DEAD(ex.status)) {
        p.exitId = undefined;
        if (ex.filled_quantity > 0) { this.finishExit(p, Math.min(p.qty, ex.filled_quantity), ex.average_price, p.wantExit ?? "exit"); if (!this.st.positions.includes(p)) return; }
        p.state = "open"; // whatever is left is sent again below
      } else if (now - (p.exitT ?? now) > EXIT_WAIT_MS) {
        const a = p.exitAttempt ?? 1;
        if (a >= MAX_EXIT_TRIES) {
          if (a === MAX_EXIT_TRIES) { p.exitAttempt = a + 1; this.log("error", `${p.symbol}: the exit order is still not filled after ${a} tries. Check Zerodha and close it by hand if needed.`, p.symbol); void notifyOnce(`mom-stuck-${this.name}-${this.date()}`, "Trading bot: an exit is stuck", "A real-money exit order has not filled. Open Zerodha and check."); }
          return;
        }
        try { await b.modify(token, ex.order_id, { order_type: "LIMIT", price: this.through(p, this.quoteOf(p), a) }); p.exitAttempt = a + 1; p.exitT = now; this.log("info", `${p.symbol}: exit order re-priced (try ${a + 1})`, p.symbol); }
        catch (e) { p.exitT = now; this.log("warn", `${p.symbol}: could not re-price the exit (${(e as Error).message})`, p.symbol); }
      }
      return;
    }
    if (p.wantExit && p.state === "open") return this.liveExit(p, orders, token, now);
    if (p.state === "open") { // keep the exchange stop in step with the trailing stop
      if (!p.slId) { if ((p.slFails ?? 0) < 5) await this.placeStop(p); return; }
      const trigger = this.slTrigger(p);
      const better = L ? trigger > (p.slTrigger ?? 0) : trigger < (p.slTrigger ?? Infinity);
      // Zerodha lets one order be changed only 25 times, so the exchange stop (the backstop if this server dies) moves in steps of at least
      // 0.4% and 10 s apart; the software stop still trails every tick. Dec 30: without this the limit was hit within half an hour and the
      // bot then retried (and was refused) thousands of times.
      const step = Math.abs(trigger - (p.slTrigger ?? trigger)) >= (p.slTrigger ?? trigger) * 0.004;
      if (better && step && !p.slFrozen && now - (p.slAt ?? 0) > 10_000) {
        try { await b.modify(token, p.slId, this.slParams(p, trigger, p.qty)); p.slTrigger = trigger; p.slAt = now; this.dirty = true; }
        catch (e) {
          p.slAt = now;
          const msg = (e as Error).message;
          if (/Maximum allowed order modifications/i.test(msg)) {
            p.slFrozen = true; this.dirty = true;
            this.log("warn", `${p.symbol}: Zerodha allows no more changes to this stop order; it stays at ${p.slTrigger} at the exchange while the software stop (${p.stop}) keeps trailing and sells it`, p.symbol);
          } else this.log("warn", `${p.symbol}: could not move the exchange stop to ${trigger} (${msg}); the software stop still watches ${p.stop}`, p.symbol);
        }
      }
    }
  }

  /** The exit is decided: the resting stop order BECOMES the exit order in one call, so the position is never unprotected. */
  private async liveExit(p: MPos, orders: Order[], token: string, now: number) {
    const b = this.d.broker!;
    const price = this.through(p, this.quoteOf(p), 0);
    if (p.slId) {
      try {
        await b.modify(token, p.slId, { order_type: "LIMIT", price, quantity: p.qty });
        p.exitId = p.slId; p.slId = undefined; p.state = "exiting"; p.exitT = now; p.exitAttempt = 1; this.dirty = true;
        this.log("info", `${p.symbol}: stop order turned into the exit order @ ${price} (${p.wantExit})`, p.symbol);
        return;
      } catch (e) {
        this.log("warn", `${p.symbol}: could not convert the stop order (${(e as Error).message}); cancelling it and sending a fresh exit`, p.symbol);
        const slId = p.slId!;
        try { await b.cancel(token, slId); p.slId = undefined; } catch { return; }
      }
    }
    // An exit-side order from us that we have not accounted for (placed, but the reply was lost)? Use it, never send a second one.
    const known = this.known();
    const prior = orders.find((o) => o.tradingsymbol === p.symbol && o.transaction_type === this.exitTx(p) && o.tag === TAG && !known.has(o.order_id) && !DEAD(o.status) && o.status !== "COMPLETE" && orderMs(o.order_timestamp) >= p.fillT - 60_000);
    if (prior) { p.exitId = prior.order_id; p.state = "exiting"; p.exitT = now; p.exitAttempt = 1; this.log("warn", `${p.symbol}: an exit order is already at Zerodha (${prior.order_id}); not sending another`, p.symbol); return; }
    try {
      p.exitId = await b.place(token, { ...this.base(p), transaction_type: this.exitTx(p), order_type: "LIMIT", price, quantity: p.qty });
      p.state = "exiting"; p.exitT = now; p.exitAttempt = 1; this.dirty = true;
      this.log("info", `${p.symbol}: exit order ${this.exitTx(p)} ${p.qty} @ ${price} (${p.wantExit})`, p.symbol);
    } catch (e) { this.log("error", `${p.symbol}: exit order failed: ${(e as Error).message}; checking Zerodha before trying again`, p.symbol); p.exitT = now; }
  }
}
