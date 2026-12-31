import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Order } from "../kite";
import { istParts } from "../ist";
import { fees } from "../fees";
import { orderMs, readControl, writeControl, type Mode, type Persist, type Trade } from "../trader";
import { bcfg, type BCfg, type Candle, type Side, dayStop, entryCheck, exitCheck, hhmm, planTrade, r2, tickCeil, tickFloor } from "./rules";
import type { BigTrade, Closed, Tick } from "./candles";
import type { UStock } from "./baseline";

export type BDeps = {
  token(): string | null;
  now(): Date;
  dir(): string;
  place(token: string, p: Record<string, string | number>): Promise<string>;
  cancel(token: string, id: string): Promise<void>;
  modify(token: string, id: string, p: Record<string, string | number>): Promise<void>;
  orders(token: string): Promise<Order[]>;
  brokerPositions?(token: string): Promise<{ tradingsymbol: string; product: string; quantity: number }[]>;
  orderMargin?(token: string, o: { symbol: string; qty: number; price: number; side?: "BUY" | "SELL" }): Promise<{ total: number; leverage: number }>;
  liveBalance?(token: string): Promise<number>;
  persist?: Persist;
  /** Real orders need BOTH mode "live" on the page AND this switch (TRADER_BREAKOUT_LIVE=true). Default: paper only. */
  liveAllowed?(): boolean;
};

export type BPos = {
  id: string; symbol: string; token: number; live: boolean;
  side?: "short"; // undefined = long (the activity page shows "(SHORT)" for side "short")
  state: "entering" | "open" | "exiting";
  qty: number; // shares held now (while entering: shares ordered)
  origQty: number;
  limit: number; entry: number; stop: number; R: number; target: number; signalLow: number; signalHigh: number;
  best: number; // most favourable price since the fill
  hit1R: boolean; halfDone: boolean;
  wantHalf?: boolean; wantAll?: string;
  entryOrderId?: string; slId?: string; exitId?: string; exitKind?: "half" | "all"; exitT?: number; exitAttempt?: number; convFail?: number;
  doneIds: string[]; // broker orders already accounted for (never adopted again)
  entryT: number; fillT?: number; cancelSent?: boolean;
  exitQty: number; exitValue: number; reasons: string[];
  margin: number; whyBuy: string; conviction?: boolean;
};

type Plan = Extract<ReturnType<typeof planTrade>, { ok: true }>;
type Pre = { ok: false; reason: string; plan?: unknown } | { ok: true; plan: Plan; required: number };

type Unsure = { symbol: string; token: number; side: Side; t: number; limit: number; stop: number; low: number; high: number; whyBuy: string };

export type BState = {
  date: string; engine: "breakout";
  positions: BPos[]; trades: Trade[];
  traded: Partial<Record<"paper" | "live", string[]>>; // 7.1
  losers: Partial<Record<"paper" | "live", number>>;
  stoppedMsg: Partial<Record<"paper" | "live", string>>; // 7.5
  blocked?: string; // an untracked broker position: no new live entries until a human checks
  unsure?: Unsure[];
  peak?: Partial<Record<"paper" | "live", number>>;
  archived?: boolean;
  snapshot?: unknown;
};

const OPEN_ST = new Set(["OPEN", "TRIGGER PENDING", "PUT ORDER REQ RECEIVED", "VALIDATION PENDING", "OPEN PENDING", "MODIFY PENDING", "MODIFY VALIDATION PENDING", "AMO REQ RECEIVED"]);
const DEAD = (s: string) => s === "CANCELLED" || s === "REJECTED";
const MAX_CONVERT_FAILS = 3;
const sideOf = (p: { side?: "short" }): Side => (p.side === "short" ? "short" : "long");
const isL = (p: { side?: "short" }) => p.side !== "short";
const entryTx = (p: { side?: "short" }) => (isL(p) ? "BUY" : "SELL");
const exitTx = (p: { side?: "short" }) => (isL(p) ? "SELL" : "BUY");

export class BreakoutEngine {
  private st!: BState;
  private uni = new Map<number, UStock>();
  private bySym = new Map<string, UStock>();
  private last = new Map<number, Tick>();
  private why = "waiting for the first 5-minute candle";
  private brokerFree: number | null = null;
  private lastBal = 0;
  private lastRecon = 0;
  private untrackedSeen = new Map<string, number>();
  private flatSeen = new Map<string, number>();
  private liveGateLogged = "";
  private manual = new Set<string>(); // stocks you trade by hand today (orders without the bot's tag): never touched by the bot
  private lastManual = 0;
  private noteManual(orders: Order[]) {
    for (const o of orders) if (o.tag !== "atrader" && !this.manual.has(o.tradingsymbol)) {
      this.manual.add(o.tradingsymbol);
      this.log("info", `You traded ${o.tradingsymbol} by hand; the bot will not trade that stock today and keeps going with the rest.`, o.tradingsymbol);
    }
  }
  feed = { connected: false, lastTickMs: 0 };

  private d: BDeps;
  private cfgFn: () => BCfg;
  constructor(d: BDeps, cfgFn: () => BCfg = bcfg) { this.d = d; this.cfgFn = cfgFn; }

  // ---------- bookkeeping ----------
  private date() { return istParts(this.d.now()).date; }
  private file(n: string) { return path.join(this.d.dir(), n); }
  log(type: string, msg: string, symbol?: string) {
    mkdirSync(this.d.dir(), { recursive: true });
    const t = this.d.now().toISOString(), date = this.date();
    appendFileSync(this.file(`activity-${date}.jsonl`), JSON.stringify({ t, type, msg, symbol }) + "\n");
    this.d.persist?.event({ t, date, type, msg, symbol }).catch((e) => console.error("db event:", (e as Error).message));
  }
  /** Section 8: every signal (taken or skipped, with the reason), big trades, and every exit with P&L in Rs and R. */
  private journal(row: Record<string, unknown>) {
    mkdirSync(this.d.dir(), { recursive: true });
    appendFileSync(this.file(`signals-${this.date()}.jsonl`), JSON.stringify({ t: this.d.now().toISOString(), ...row }) + "\n");
  }
  private ensureDay() {
    const date = this.date();
    if (this.st?.date === date) return;
    try { this.st = JSON.parse(readFileSync(this.file(`trader-${date}.json`), "utf8")); if (this.st.engine !== "breakout") throw new Error("other engine"); }
    catch { this.st = { date, engine: "breakout", positions: [], trades: [], traded: {}, losers: {}, stoppedMsg: {} }; }
  }
  save() { mkdirSync(this.d.dir(), { recursive: true }); writeFileSync(this.file(`trader-${this.st.date}.json`), JSON.stringify(this.st)); }
  state() { this.ensureDay(); return this.st; }

  setUniverse(list: UStock[]) {
    this.uni = new Map(list.map((s) => [s.token, s]));
    this.bySym = new Map(list.map((s) => [s.symbol, s]));
  }
  universeSize() { return this.uni.size; }
  openTokens() { this.ensureDay(); return this.st.positions.map((p) => p.token); }

  private tick(sym: string) { return this.bySym.get(sym)?.tick ?? 0.05; }
  private modeNow(): { mode: Mode; live: boolean; paused: boolean; flatten: boolean } {
    const c = readControl(this.d.dir(), this.date());
    let mode = c.mode;
    if (mode === "live" && !(this.d.liveAllowed?.() ?? process.env.TRADER_BREAKOUT_LIVE === "true")) {
      if (this.liveGateLogged !== this.date()) { this.liveGateLogged = this.date(); this.log("warn", "Mode is LIVE on the page, but the breakout rules are paper-only until TRADER_BREAKOUT_LIVE=true is set on the server (rulebook 9: backtest, 2-4 weeks paper, then live at 0.25% risk). Trading on PAPER."); }
      mode = "paper";
    }
    return { mode, live: mode === "live", paused: c.paused, flatten: c.flatten };
  }
  private key(live: boolean) { return live ? "live" : "paper"; }
  /** The price we would get closing now: the bid for a long, the offer for a short. */
  private closePx(p: BPos) { const t = this.last.get(p.token); return (isL(p) ? t?.bid : t?.ask) || t?.last || p.entry; }
  private lastOf(p: BPos) { return this.last.get(p.token)?.last ?? p.entry; }
  private grossOf(p: BPos, qty: number, exitValue: number) { return isL(p) ? exitValue - p.entry * qty : p.entry * qty - exitValue; }
  private feesOf(p: BPos, qty: number, exitValue: number) { return isL(p) ? fees(p.entry * qty, exitValue) : fees(exitValue, p.entry * qty); }

  private pnl(live: boolean) {
    const realized = this.st.trades.filter((t) => t.live === live).reduce((a, t) => a + t.pnl, 0);
    let unreal = 0;
    for (const p of this.st.positions) {
      if (p.live !== live || p.state === "entering") continue;
      const val = p.exitValue + this.lastOf(p) * p.qty, qty = p.exitQty + p.qty;
      unreal += this.grossOf(p, qty, val) - this.feesOf(p, qty, val);
    }
    return { realized: r2(realized), unrealized: r2(unreal), day: r2(realized + unreal) };
  }
  private budget(live: boolean, cfg: BCfg) {
    const realized = this.st.trades.filter((t) => t.live === live).reduce((a, t) => a + t.pnl, 0);
    const inUse = this.st.positions.filter((p) => p.live === live).reduce((a, p) => a + p.margin * (p.qty / Math.max(1, p.origQty)), 0);
    const free = Math.max(0, cfg.capital + realized - inUse);
    return { capital: cfg.capital, equity: r2(cfg.capital + realized), inUse: r2(inUse), free: r2(live && this.brokerFree !== null ? Math.min(free, this.brokerFree) : free), brokerFree: this.brokerFree };
  }

  // ---------- 2: ticks (paper fills and stops happen here, like the exchange would do them) ----------
  onTicks(ticks: Tick[], bigs: { token: number; big: BigTrade }[] = []) {
    this.ensureDay();
    const now = this.d.now().getTime();
    this.feed.lastTickMs = now;
    for (const t of ticks) this.last.set(t.token, t);
    for (const b of bigs) {
      const s = this.uni.get(b.token);
      if (s) this.journal({ kind: "big trade", symbol: s.symbol, ...b.big, held: this.st.positions.some((p) => p.token === b.token) });
    }
    const byTok = new Map(ticks.map((t) => [t.token, t]));
    for (const p of [...this.st.positions]) {
      const t = byTok.get(p.token); if (!t || !t.last) continue;
      const L = isL(p);
      if (p.state === "entering") {
        if (!p.live) {
          if (L) { const ask = t.ask || t.last; if (ask <= p.limit) this.becomeOpen(p, Math.min(p.limit, ask), p.qty); }
          else { const bid = t.bid || t.last; if (bid >= p.limit) this.becomeOpen(p, Math.max(p.limit, bid), p.qty); }
        }
        continue;
      }
      if (p.fillT !== undefined) p.best = L ? Math.max(p.best, t.last) : Math.min(p.best, t.last);
      const through = (buf: number) => (L ? t.last <= p.stop * (1 - buf) : t.last >= p.stop * (1 + buf));
      if (p.live) {
        // Software back-up: the exchange stop should act first; if the price is clearly through it and nothing happened, exit.
        if (!p.wantAll && p.state === "open" && through(p.slId ? 0.003 : 0)) p.wantAll = p.hit1R ? "stop at entry (software)" : "stop-loss (software)";
      } else if (through(0)) {
        this.fill(p, p.qty, t.last, p.hit1R ? "stop at entry" : "stop-loss");
      }
    }
  }

  private becomeOpen(p: BPos, price: number, qty: number): Promise<void> | undefined {
    p.entry = r2(price); p.qty = qty; p.origQty = qty; p.state = "open"; p.fillT = this.d.now().getTime();
    p.R = r2(Math.abs(p.entry - p.stop)); p.target = r2(isL(p) ? p.entry + 2 * p.R : p.entry - 2 * p.R); p.best = p.entry;
    const sg = isL(p) ? 1 : -1;
    this.log("entry", `${p.live ? "LIVE" : "paper"} ${isL(p) ? "BUY" : "SHORT (sell first)"} ${qty} ${p.symbol} @ ${p.entry} · stop ${p.stop} · R ₹${p.R} (risk ≈ ₹${r2(p.R * qty)}) · 1R ${r2(p.entry + sg * p.R)} · 2R ${p.target}${p.conviction ? " · HIGH CONVICTION" : ""} — ${p.whyBuy}`, p.symbol);
    this.journal({ kind: "entry", symbol: p.symbol, side: sideOf(p), live: p.live, qty, entry: p.entry, stop: p.stop, R: p.R, conviction: !!p.conviction });
    if (isL(p) ? p.stop >= p.entry : p.stop <= p.entry) { p.wantAll = "filled beyond the stop"; return; }
    if (p.live) return this.placeStop(p);
  }

  private slOrder(p: BPos, qty: number, trigger: number) {
    const tk = this.tick(p.symbol);
    return { order_type: "SL", trigger_price: trigger, price: isL(p) ? tickFloor(trigger * 0.993, tk) : tickCeil(trigger * 1.007, tk), quantity: qty };
  }

  /** 5.5: the stop goes to the exchange as soon as the entry fills. */
  private async placeStop(p: BPos) {
    const token = this.d.token(); if (!token) return;
    try {
      p.slId = await this.d.place(token, { exchange: "NSE", tradingsymbol: p.symbol, transaction_type: exitTx(p), product: "MIS", validity: "DAY", tag: "atrader", ...this.slOrder(p, p.qty, p.stop) });
      this.save();
    } catch (e) { this.log("error", `Could not place the exchange stop for ${p.symbol}: ${(e as Error).message}. Software stop active.`, p.symbol); }
  }

  /** Record `qty` shares closed at `price`; finishes the trade when nothing is left. */
  private fill(p: BPos, qty: number, price: number, reason: string) {
    if (qty <= 0) return;
    p.exitQty += qty; p.exitValue += qty * price; p.qty -= qty;
    p.reasons.push(`${qty} @ ${r2(price)}: ${reason}`);
    const verb = isL(p) ? "SOLD" : "BOUGHT BACK";
    if (p.qty > 0) { this.log("exit", `${p.live ? "LIVE" : "paper"} ${verb} ${qty} ${p.symbol} @ ${r2(price)} (${reason}); ${p.qty} left`, p.symbol); return; }
    const q = p.exitQty, gross = this.grossOf(p, q, p.exitValue), fee = this.feesOf(p, q, p.exitValue);
    const rMult = r2(gross / (p.R * q || 1));
    const now = this.d.now();
    const t: Trade & { side?: string; r?: number } = {
      whyBuy: p.whyBuy, whySell: p.reasons.join("; "), held: Math.round((now.getTime() - (p.fillT ?? p.entryT)) / 60000),
      symbol: p.symbol, live: p.live, qty: q, entry: p.entry, exit: r2(p.exitValue / q), reason, pnl: r2(gross - fee), fees: r2(fee),
      entryT: new Date(p.fillT ?? p.entryT).toISOString(), exitT: now.toISOString(), side: sideOf(p), r: rMult,
    };
    this.st.trades.push(t);
    this.st.positions = this.st.positions.filter((x) => x !== p);
    const k = this.key(p.live);
    if (gross < 0) this.st.losers[k] = (this.st.losers[k] ?? 0) + 1;
    this.d.persist?.trade({ ...t, date: this.st.date }).catch((e) => console.error("db trade:", (e as Error).message));
    this.journal({ kind: "exit", symbol: p.symbol, side: sideOf(p), live: p.live, qty: q, entry: p.entry, exit: t.exit, R: p.R, rMult, gross: r2(gross), fees: t.fees, net: t.pnl, exits: p.reasons });
    this.log("exit", `${p.live ? "LIVE" : "paper"} CLOSED ${isL(p) ? "" : "SHORT "}${p.symbol}: ${q} @ avg ${t.exit} vs ${isL(p) ? "buy" : "sell"} ${p.entry} · ${rMult}R · net ₹${t.pnl} (charges ₹${t.fees}) — ${t.whySell}`, p.symbol);
  }

  // ---------- 2.4: at every 5-minute candle close ----------
  async onCandles(closed: Closed[]) {
    this.ensureDay();
    const cfg = this.cfgFn();
    const m = this.modeNow();
    const closeOf = (c: Candle) => istParts(new Date(c.t + 5 * 60_000)).minutes;
    const closeMin = closed.length ? Math.max(...closed.map((c) => closeOf(c.candle))) : 0;

    // 6. Exits first, in the rulebook's order.
    for (const c of closed) {
      for (const p of this.st.positions.filter((x) => x.token === c.token && x.state === "open")) {
        if (p.fillT !== undefined && c.candle.t >= p.fillT) p.best = isL(p) ? Math.max(p.best, c.candle.h) : Math.min(p.best, c.candle.l);
        const vwap = this.last.get(c.token)?.atp ?? 0;
        for (const a of exitCheck({ side: sideOf(p), entry: p.entry, R: p.R, best: p.best, hit1R: p.hit1R, halfDone: p.halfDone }, c.candle, c.prev, vwap, cfg)) {
          if (a.kind === "stopToEntry") await this.stopToEntry(p);
          else if (a.kind === "sellHalf") { if (p.live) p.wantHalf = true; else this.paperHalf(p); }
          else if (!p.wantAll) p.wantAll = a.reason;
          if (!this.st.positions.includes(p)) break;
        }
        if (!p.live && p.wantAll && this.st.positions.includes(p)) this.fill(p, p.qty, this.closePx(p), p.wantAll);
      }
    }
    if (m.live || this.st.positions.some((p) => p.live)) await this.executeLive();

    // 3 / 4. Entries. 7.3-7.5: realised loss and losing trades stop new entries for the rest of the day.
    const k = this.key(m.live);
    const pl = this.pnl(m.live);
    const limitsOn = m.live ? cfg.liveDayLimits : cfg.paperDayLimits;
    const stopMsg = limitsOn ? this.st.stoppedMsg[k] ?? dayStop(pl.realized, this.st.losers[k] ?? 0, cfg) : null;
    if (stopMsg && !this.st.stoppedMsg[k]) { this.st.stoppedMsg[k] = stopMsg; this.log("risk", `No new trades today: ${stopMsg}. Open trades keep their exits.`); }
    const blocked = m.mode === "off" ? "mode is off" : m.paused ? "entries are paused" : null; // your manual trades never block the bot
    type Sp = { s: UStock; c: Closed; side: Side; r: ReturnType<typeof entryCheck>; bigRecent: number };
    const spikes: Sp[] = [];
    for (const c of closed) {
      const s = this.uni.get(c.token); if (!s) continue;
      const t = this.last.get(c.token);
      const ctx = {
        candle: c.candle, closeMinutes: closeOf(c.candle), dayHighBefore: c.dayHighBefore, dayLowBefore: Number.isFinite(c.dayLowBefore) ? c.dayLowBefore : 0,
        vwap: t?.atp ?? 0, prevClose: t?.prevClose || s.prevClose, upperCircuit: s.upperCircuit, lowerCircuit: s.lowerCircuit, normalVol: s.slots[c.candle.slot],
        account: { tradedToday: cfg.onePerStock ? (this.st.traded[k] ?? []).includes(s.symbol) : this.st.positions.some((p) => p.symbol === s.symbol && p.live === m.live),
          // With swapping on, a full book is decided below (where a much stronger signal can replace the weakest trade).
          open: Math.min(this.st.positions.filter((p) => p.live === m.live).length, cfg.swap ? cfg.maxPositions - 1 : Infinity), dayStopped: blocked ?? stopMsg },
      };
      // A candle can only be a breakout one way: pick the side its close points to.
      const side: Side = cfg.shorts && c.candle.c < c.candle.o ? "short" : "long";
      const r = entryCheck(ctx, side, cfg);
      if (r.volX < cfg.volMult) continue;
      const recent = [c.candle, ...c.prev.slice(-2)];
      const bigRecent = recent.reduce((a, k2) => a + ((side === "long" ? k2.bigB : k2.bigS) ?? 0), 0); // 3 BONUS: big trades with us
      spikes.push({ s, c, side, r, bigRecent });
    }
    spikes.sort((a, b) => b.r.volX - a.r.volX);
    let taken = 0;
    for (const sp of spikes) {
      let reason = sp.r.reason, plan: unknown;
      if (sp.r.ok) {
        const mine = this.st.positions.filter((p) => p.live === m.live && !p.wantAll);
        let room = mine.length < cfg.maxPositions;
        let pre: Pre | undefined;
        if (!room && cfg.swap && sp.r.volX >= cfg.swapVolX) {
          // Only close a trade for a signal that can actually be entered (Dec 14: four swaps closed a trade, then the new signal was refused).
          pre = await this.precheck(sp.s, sp.c.candle, sp.side, m.live, cfg);
          if (pre.ok) room = await this.swapOut(mine, sp.s.symbol, sp.r.volX, cfg);
        }
        if (pre && !pre.ok) reason = pre.reason;
        else if (!room) reason = `fewer than ${cfg.maxPositions} open (${mine.length} open after earlier signals this candle)`;
        else {
          const res = await this.tryEnter(sp.s, sp.c.candle, sp.side, m.live, cfg, sp.bigRecent > 0, pre);
          reason = res.reason; plan = res.plan;
          if (res.ok) taken++;
        }
      }
      const cd = sp.c.candle;
      this.journal({
        kind: "signal", symbol: sp.s.symbol, side: sp.side, slot: cd.slot, candle: { o: cd.o, h: cd.h, l: cd.l, c: cd.c, v: cd.v, buyVol: cd.bv, sellVol: cd.sv }, volX: sp.r.volX,
        dayHighBefore: sp.c.dayHighBefore, dayLowBefore: sp.c.dayLowBefore, bigTrades: { buy: cd.bigB, sell: cd.bigS, neutral: cd.bigN, list: sp.c.big }, highConviction: sp.bigRecent > 0,
        taken: reason === "taken", reason, plan, mode: k, checks: sp.r.checks,
      });
    }
    if (closed.length) {
      const fails = spikes.filter((x) => !x.r.ok).map((x) => x.r.reason.replace(/ \(.*/, ""));
      const top = Object.entries(fails.reduce<Record<string, number>>((a, f) => ((a[f] = (a[f] ?? 0) + 1), a), {})).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([f, n]) => `${n}× ${f}`);
      this.why = `candle ${hhmm(closeMin)}: ${spikes.length} volume spike(s) of ${closed.length} stocks${taken ? `, ${taken} traded` : spikes.length ? `, none traded (${top.join(", ") || "limits"})` : ""}`;
    }
    this.snapshot(m, cfg);
    this.save();
  }

  /** Close the weakest open trade (below +0.5R, not yet at 1R, open at least swapMinHoldMin minutes) to make room for a much stronger signal. */
  private async swapOut(mine: BPos[], forSym: string, volX: number, cfg: BCfg): Promise<boolean> {
    const rNow = (p: BPos) => ((isL(p) ? 1 : -1) * (this.lastOf(p) - p.entry)) / (p.R || 1);
    const now = this.d.now().getTime();
    const oldEnough = (p: BPos) => p.fillT !== undefined && now - p.fillT >= cfg.swapMinHoldMin * 60_000;
    const weak = mine.filter((p) => p.state === "open" && !p.hit1R && rNow(p) < 0.5 && oldEnough(p)).sort((a, b) => rNow(a) - rNow(b))[0];
    if (!weak) return false;
    weak.wantAll = `swapped out for a stronger signal in ${forSym} (${volX}x volume)`;
    this.log("info", `${weak.symbol} at ${r2(rNow(weak))}R is closed to make room for ${forSym} (${volX}x normal volume)`, weak.symbol);
    if (!weak.live) this.fill(weak, weak.qty, this.closePx(weak), weak.wantAll);
    else await this.executeLive();
    return true;
  }

  /** Everything that can refuse a signal before money is involved: the stop/size plan, login, manual trading, intraday (MIS) permission. */
  private async precheck(s: UStock, candle: Candle, side: Side, live: boolean, cfg: BCfg): Promise<Pre> {
    const t = this.last.get(s.token);
    const px = t?.last || candle.c;
    const plan = planTrade(px, candle, s.tick, side, cfg);
    if (!plan.ok) return { ok: false, reason: plan.reason };
    const token = this.d.token();
    if (live && !token) return { ok: false, reason: "not logged in" };
    if (live && this.manual.has(s.symbol)) return { ok: false, reason: "you are trading this stock by hand today; the bot leaves it alone" };
    const L = side === "long";
    // 1.2 / 4.9: intraday must be allowed (ASM/GSM/T2T get no MIS leverage; a short needs MIS short-selling), and the margin must fit.
    let required = (plan.qty * plan.limit) / 5;
    if (this.d.orderMargin && token) {
      try {
        const mg = await this.d.orderMargin(token, { symbol: s.symbol, qty: plan.qty, price: plan.limit, side: L ? "BUY" : "SELL" });
        if (!(mg.leverage > 1)) return { ok: false, reason: `intraday (MIS) ${L ? "buying" : "short selling"} not allowed (leverage ${mg.leverage}x)`, plan };
        required = mg.total;
      } catch (e) { return { ok: false, reason: `margin check failed (${L ? "buy" : "short"} may not be allowed intraday): ${(e as Error).message.slice(0, 80)}`, plan }; }
    }
    return { ok: true, plan, required };
  }

  private async tryEnter(s: UStock, candle: Candle, side: Side, live: boolean, cfg: BCfg, conviction: boolean, pre?: Pre): Promise<{ ok: boolean; reason: string; plan?: unknown }> {
    const ck = pre ?? (await this.precheck(s, candle, side, live, cfg));
    if (!ck.ok) return ck;
    const { plan } = ck;
    let { required } = ck;
    let qty = plan.qty;
    const t = this.last.get(s.token);
    const token = this.d.token();
    const L = side === "long";
    const free = this.budget(live, cfg).free;
    if (required > free) {
      const smaller = Math.floor(qty * (free / required) * 0.95);
      if (smaller < 1) return { ok: false, reason: `needs ₹${r2(required)} margin, only ₹${r2(free)} free`, plan };
      required = required * (smaller / qty); qty = smaller;
    }
    const now = this.d.now().getTime();
    const vx = r2(candle.v / (s.slots[candle.slot] || 1));
    const whyBuy = L
      ? `5-min candle ${candle.slot} closed above the day's high on ${vx}x normal volume (buy vol ${candle.bv ?? "?"} vs sell ${candle.sv ?? "?"}), strong close above VWAP${conviction ? ", big BUY trades seen" : ""}. Limit ${plan.limit}, stop ${plan.stop} (candle low − 1 tick), R ₹${plan.R}.`
      : `SHORT: 5-min candle ${candle.slot} closed below the day's low on ${vx}x normal volume (sell vol ${candle.sv ?? "?"} vs buy ${candle.bv ?? "?"}), weak close below VWAP${conviction ? ", big SELL trades seen" : ""}. Limit ${plan.limit}, stop ${plan.stop} (candle high + 1 tick), R ₹${plan.R}.`;
    const p: BPos = {
      id: `${s.symbol}-${now}`, symbol: s.symbol, token: s.token, live, side: L ? undefined : "short", state: "entering", qty, origQty: qty,
      limit: plan.limit, entry: plan.limit, stop: plan.stop, R: plan.R, target: r2(L ? plan.limit + 2 * plan.R : plan.limit - 2 * plan.R), signalLow: candle.l, signalHigh: candle.h,
      best: plan.limit, hit1R: false, halfDone: false, doneIds: [], entryT: now, exitQty: 0, exitValue: 0, reasons: [], margin: required, whyBuy, conviction,
    };
    const k = this.key(live);
    (this.st.traded[k] ??= []).push(s.symbol);
    if (!live) {
      this.st.positions.push(p);
      this.log("info", `paper ${L ? "buy" : "short"} order ${s.symbol} ${qty} @ ${plan.limit} (limit = price ${L ? "+" : "−"} 0.1%; cancelled if not filled in 2 min)`, s.symbol);
      if (t && (L ? (t.ask || t.last) <= p.limit : (t.bid || t.last) >= p.limit)) this.becomeOpen(p, L ? Math.min(p.limit, t.ask || t.last) : Math.max(p.limit, t.bid || t.last), qty);
      return { ok: true, reason: "taken", plan: { ...plan, qty } };
    }
    const mark: Unsure = { symbol: s.symbol, token: s.token, side, t: now, limit: plan.limit, stop: plan.stop, low: candle.l, high: candle.h, whyBuy };
    (this.st.unsure ??= []).push(mark);
    try {
      p.entryOrderId = await this.d.place(token!, { exchange: "NSE", tradingsymbol: s.symbol, transaction_type: entryTx(p), order_type: "LIMIT", price: plan.limit, quantity: qty, product: "MIS", validity: "DAY", tag: "atrader" });
    } catch (e) {
      this.log("error", `${L ? "Buy" : "Short"} order for ${s.symbol} failed: ${(e as Error).message}. Checking the broker in case it was taken anyway.`, s.symbol);
      return { ok: false, reason: `order failed: ${(e as Error).message.slice(0, 80)}`, plan };
    }
    this.st.unsure = this.st.unsure.filter((x) => x !== mark);
    this.st.positions.push(p);
    this.log("info", `LIVE ${L ? "buy" : "short"} order ${s.symbol} ${qty} @ ${plan.limit} (≈₹${Math.round(qty * plan.limit)} value, ₹${Math.round(required)} margin, risk ≈ ₹${r2(qty * plan.R)})`, s.symbol);
    return { ok: true, reason: "taken", plan: { ...plan, qty } };
  }

  /** 6.2: the stop moves to the entry price. */
  private async stopToEntry(p: BPos) {
    p.hit1R = true;
    const L = isL(p);
    const cps = this.cfgFn().beCoverCharges ? this.feesOf(p, p.qty, p.entry * p.qty) / Math.max(1, p.qty) : 0; // charges per share
    const ns = L ? tickCeil(p.entry + cps, this.tick(p.symbol)) : tickFloor(p.entry - cps, this.tick(p.symbol));
    if (L ? ns <= p.stop : ns >= p.stop) return;
    if (L ? this.lastOf(p) <= ns : this.lastOf(p) >= ns) { p.wantAll = "stop at entry (price already back at the entry when 1R was confirmed)"; p.stop = ns; return; }
    if (p.live && p.slId) {
      try { await this.d.modify(this.d.token()!, p.slId, this.slOrder(p, p.qty, ns)); }
      catch (e) { this.log("warn", `Could not move the exchange stop for ${p.symbol} to the entry (${(e as Error).message}); the software stop uses ${ns}`, p.symbol); }
    }
    this.log("info", `${p.symbol} reached 1R: stop moved ${p.stop} -> ${ns} (entry). ${cps ? "This trade can no longer lose money after charges." : "This trade can no longer lose before charges."}`, p.symbol);
    p.stop = ns;
  }

  private paperHalf(p: BPos) {
    const half = Math.floor(p.qty / 2);
    p.halfDone = true;
    if (half >= 1) this.fill(p, half, this.closePx(p), "2R: closed half");
  }

  // ---------- live order handling ----------
  private exitPx(p: BPos, attempt: number) {
    const tk = this.tick(p.symbol), x = 0.003 + 0.004 * attempt;
    return isL(p) ? tickFloor(this.closePx(p) * (1 - x), tk) : tickCeil(this.closePx(p) * (1 + x), tk);
  }

  /** An exit-side order at the broker for this position that we have not accounted for (e.g. placed, but the reply was lost). */
  private prior(p: BPos, orders: Order[]) {
    const known = new Set([p.entryOrderId, p.slId, p.exitId, ...p.doneIds].filter(Boolean));
    return orders.find((o) => o.tradingsymbol === p.symbol && o.transaction_type === exitTx(p) && o.tag === "atrader" && !known.has(o.order_id) && !DEAD(o.status) && orderMs(o.order_timestamp) >= p.entryT - 60_000);
  }

  private async executeLive(orders?: Order[]) {
    const token = this.d.token(); if (!token) return;
    for (const p of [...this.st.positions]) {
      if (!p.live || p.state === "entering" || p.exitId) continue;
      if (!p.wantAll && !p.wantHalf) continue;
      try {
        if (!orders) orders = await this.d.orders(token);
        const pr = this.prior(p, orders);
        if (pr) {
          p.exitId = pr.order_id; p.exitKind = p.wantAll ? "all" : "half"; p.exitT = this.d.now().getTime(); p.exitAttempt = 1;
          this.log("warn", `${p.symbol}: an exit order is already at the broker (${pr.order_id}); not sending another`, p.symbol);
          continue;
        }
        if (p.wantAll) await this.liveAll(token, p);
        else if (p.wantHalf) await this.liveHalf(token, p);
      } catch (e) { this.log("error", `${p.symbol}: ${(e as Error).message} (other positions unaffected)`, p.symbol); }
    }
  }

  private async liveAll(token: string, p: BPos) {
    if (p.slId) {
      // The resting stop BECOMES the exit order in one call, so the position is never unprotected.
      try {
        await this.d.modify(token, p.slId, { order_type: "LIMIT", price: this.exitPx(p, 0), quantity: p.qty });
        p.exitId = p.slId; p.slId = undefined; p.exitKind = "all"; p.state = "exiting"; p.exitT = this.d.now().getTime(); p.exitAttempt = 1; p.convFail = 0;
        this.log("info", `Exit ${p.symbol}: stop order converted into the exit order (${p.wantAll})`, p.symbol);
        return;
      } catch (e) {
        p.convFail = (p.convFail ?? 0) + 1;
        this.log("warn", `Could not convert the stop for ${p.symbol} (${(e as Error).message}); stop stays active (try ${p.convFail}/${MAX_CONVERT_FAILS})`, p.symbol);
        if (p.convFail < MAX_CONVERT_FAILS) return;
      }
      const sl = p.slId!;
      try { await this.d.cancel(token, sl); p.doneIds.push(sl); p.slId = undefined; }
      catch (e) { this.log("warn", `Could not cancel the stop for ${p.symbol} (${(e as Error).message}); re-checking`, p.symbol); return; }
    }
    const price = this.exitPx(p, 0);
    p.state = "exiting";
    try {
      p.exitId = await this.d.place(token, { exchange: "NSE", tradingsymbol: p.symbol, transaction_type: exitTx(p), order_type: "LIMIT", price, quantity: p.qty, product: "MIS", validity: "DAY", tag: "atrader" });
      p.exitKind = "all"; p.exitT = this.d.now().getTime(); p.exitAttempt = 1;
      this.log("info", `Exit order ${p.symbol} ${exitTx(p)} ${p.qty} @ ${price} (${p.wantAll})`, p.symbol);
    } catch (e) { this.log("error", `Exit order failed for ${p.symbol}: ${(e as Error).message}`, p.symbol); }
  }

  /** 6.3: shrink the stop to the half that stays, THEN close the other half (never more shares on order than we hold). */
  private async liveHalf(token: string, p: BPos) {
    const half = Math.floor(p.qty / 2);
    if (half < 1) { p.halfDone = true; p.wantHalf = false; this.log("info", `${p.symbol} reached 2R with 1 share: nothing to halve; the trailing exit manages it`, p.symbol); return; }
    if (p.slId) {
      try { await this.d.modify(token, p.slId, this.slOrder(p, p.qty - half, p.stop)); }
      catch (e) { this.log("warn", `Could not resize the stop for ${p.symbol} before closing half (${(e as Error).message}); will retry`, p.symbol); return; }
    }
    const price = this.exitPx(p, 0);
    try {
      p.exitId = await this.d.place(token, { exchange: "NSE", tradingsymbol: p.symbol, transaction_type: exitTx(p), order_type: "LIMIT", price, quantity: half, product: "MIS", validity: "DAY", tag: "atrader" });
      p.exitKind = "half"; p.exitT = this.d.now().getTime(); p.exitAttempt = 1;
      this.log("info", `${p.symbol} reached 2R: closing half (${half} @ ${price}); the stop now covers the other ${p.qty - half}`, p.symbol);
    } catch (e) {
      this.log("error", `Half-close order failed for ${p.symbol}: ${(e as Error).message}; will re-check the broker before retrying`, p.symbol);
    }
  }

  private async resizeStop(token: string, p: BPos) {
    if (!p.slId || p.qty < 1) return;
    try { await this.d.modify(token, p.slId, this.slOrder(p, p.qty, p.stop)); }
    catch (e) { this.log("warn", `Could not resize the stop for ${p.symbol} to ${p.qty} (${(e as Error).message})`, p.symbol); }
  }

  /** Read the broker's order book and move every live position forward. */
  private async syncLive(token: string, orders: Order[]) {
    const now = this.d.now().getTime();
    const cfg = this.cfgFn();
    const byId = new Map(orders.map((o) => [o.order_id, o]));
    for (const p of [...this.st.positions]) {
      if (!p.live) continue;
      try {
        if (p.state === "entering") {
          const o = p.entryOrderId ? byId.get(p.entryOrderId) : undefined;
          const age = now - p.entryT;
          if (!o) { if (age > 60_000) { this.st.positions = this.st.positions.filter((x) => x !== p); this.log("warn", `Entry order for ${p.symbol} not found at the broker; dropped`, p.symbol); } continue; }
          if (o.status === "COMPLETE" || (DEAD(o.status) && o.filled_quantity > 0)) { p.doneIds.push(o.order_id); await this.becomeOpen(p, o.average_price, o.filled_quantity); continue; }
          if (DEAD(o.status)) { this.st.positions = this.st.positions.filter((x) => x !== p); this.log("info", `Entry for ${p.symbol} ${o.status.toLowerCase()}${o.status_message ? `: ${o.status_message}` : ""}; skipped`, p.symbol); continue; }
          if (age > cfg.entryTimeoutSec * 1000 && !p.cancelSent) {
            try { await this.d.cancel(token, o.order_id); p.cancelSent = true; this.log("info", `Entry for ${p.symbol} not filled in 2 minutes: cancelled (any part already filled is kept and protected)`, p.symbol); }
            catch (e) { this.log("warn", `Could not cancel the entry for ${p.symbol}: ${(e as Error).message}`, p.symbol); }
          }
          continue;
        }
        if (p.slId) {
          const sl = byId.get(p.slId);
          if (sl?.status === "COMPLETE") { p.doneIds.push(sl.order_id); p.slId = undefined; this.fill(p, Math.min(p.qty, sl.filled_quantity || p.qty), sl.average_price, p.hit1R ? "stop at entry (exchange)" : "stop-loss (exchange)"); if (!this.st.positions.includes(p)) continue; }
          else if (sl && DEAD(sl.status)) { p.doneIds.push(sl.order_id); p.slId = undefined; this.log("warn", `Stop order for ${p.symbol} was ${sl.status.toLowerCase()}; software stop active`, p.symbol); }
        }
        if (p.exitId) {
          const ex = byId.get(p.exitId);
          if (!ex) continue;
          if (ex.status === "COMPLETE" || DEAD(ex.status)) {
            const kind = p.exitKind; const reason = kind === "half" ? "2R: closed half" : (p.wantAll ?? "exit");
            p.doneIds.push(ex.order_id); p.exitId = undefined; p.exitKind = undefined;
            if (ex.filled_quantity > 0) this.fill(p, Math.min(p.qty, ex.filled_quantity), ex.average_price, reason);
            if (!this.st.positions.includes(p)) continue;
            if (kind === "half") {
              if (ex.filled_quantity > 0) { p.halfDone = true; p.wantHalf = false; }
              await this.resizeStop(token, p); // stop = exactly what we still hold
            }
            if (p.state === "exiting" && !p.slId) p.state = "open"; // the rest is re-sent by executeLive (wantAll stays set)
          } else if (now - (p.exitT ?? now) > cfg.exitTimeoutSec * 1000) {
            const a = p.exitAttempt ?? 1;
            try { await this.d.modify(token, ex.order_id, { order_type: "LIMIT", price: this.exitPx(p, a) }); p.exitAttempt = a + 1; p.exitT = now; this.log("info", `Exit ${p.symbol} repriced (try ${a + 1})`, p.symbol); }
            catch (e) { this.log("warn", `Could not reprice the exit for ${p.symbol}: ${(e as Error).message}`, p.symbol); p.exitT = now; }
          }
        }
      } catch (e) { this.log("error", `${p.symbol}: ${(e as Error).message} (other positions unaffected)`, p.symbol); }
    }
  }

  /** Entries whose placement errored, broker positions we do not know, and positions the broker shows flat. */
  private async reconcile(token: string, orders: Order[]) {
    const now = this.d.now().getTime();
    for (const u of [...(this.st.unsure ?? [])]) {
      const tracked = new Set(this.st.positions.flatMap((p) => [p.entryOrderId, ...p.doneIds]));
      const tx = u.side === "long" ? "BUY" : "SELL";
      const found = orders.filter((o) => o.tradingsymbol === u.symbol && o.transaction_type === tx && o.tag === "atrader" && !tracked.has(o.order_id) && orderMs(o.order_timestamp) >= u.t - 60_000);
      if (!found.length) { if (now - u.t > 60_000) this.st.unsure = (this.st.unsure ?? []).filter((x) => x !== u); continue; }
      let ok = true;
      for (const o of found) {
        if (OPEN_ST.has(o.status)) { try { await this.d.cancel(token, o.order_id); this.log("warn", `Cancelled an untracked ${tx} for ${u.symbol} found after a placement error`, u.symbol); } catch { ok = false; continue; } }
        if (o.filled_quantity > 0) {
          const p: BPos = { id: `${u.symbol}-${now}`, symbol: u.symbol, token: u.token, live: true, side: u.side === "short" ? "short" : undefined, state: "entering", qty: o.filled_quantity, origQty: o.filled_quantity, limit: u.limit, entry: o.average_price, stop: u.stop, R: 0, target: 0, signalLow: u.low, signalHigh: u.high, best: o.average_price, hit1R: false, halfDone: false, doneIds: [o.order_id], entryT: u.t, exitQty: 0, exitValue: 0, reasons: [], margin: (o.average_price * o.filled_quantity) / 5, whyBuy: `${u.whyBuy} (recovered after a placement timeout)` };
          this.st.positions.push(p);
          this.log("warn", `Adopted a filled ${tx} for ${u.symbol} (${o.filled_quantity} @ ${o.average_price}) whose placement reply was lost; placing its stop`, u.symbol);
          await this.becomeOpen(p, o.average_price, o.filled_quantity);
        }
      }
      if (ok) this.st.unsure = (this.st.unsure ?? []).filter((x) => x !== u);
    }
    if (!this.d.brokerPositions || now - this.lastRecon < 60_000) return;
    this.lastRecon = now;
    let bp: { tradingsymbol: string; product: string; quantity: number }[];
    try { bp = (await this.d.brokerPositions(token)).filter((x) => x.product === "MIS" && x.quantity !== 0); }
    catch (e) { this.log("warn", `Reconcile skipped: ${(e as Error).message}`); return; }
    const known = new Set(this.st.positions.filter((p) => p.live).map((p) => p.symbol));
    const seen = new Set<string>();
    for (const b of bp) {
      if (known.has(b.tradingsymbol)) continue;
      seen.add(b.tradingsymbol);
      const n = (this.untrackedSeen.get(b.tradingsymbol) ?? 0) + 1; this.untrackedSeen.set(b.tradingsymbol, n);
      if (n >= 2 && !this.manual.has(b.tradingsymbol)) {
        this.manual.add(b.tradingsymbol);
        this.log("info", `${b.tradingsymbol} (qty ${b.quantity}) is a position you hold by hand, not the bot's. The bot keeps trading and leaves this stock alone.`, b.tradingsymbol);
      }
    }
    for (const k of [...this.untrackedSeen.keys()]) if (!seen.has(k)) this.untrackedSeen.delete(k);
    const at = new Set(bp.map((b) => b.tradingsymbol));
    const flat = new Set<string>();
    for (const p of [...this.st.positions]) {
      if (!p.live || p.state === "entering" || now - (p.fillT ?? p.entryT) < 120_000 || at.has(p.symbol)) continue;
      if (this.manual.has(p.symbol)) continue; // a manual trade in the same stock can net the broker position to zero: trust our own orders instead
      flat.add(p.id);
      const n = (this.flatSeen.get(p.id) ?? 0) + 1; this.flatSeen.set(p.id, n);
      if (n < 2) continue;
      this.log("warn", `${p.symbol}: the broker shows it flat; cancelling its orders and recording it closed`, p.symbol);
      for (const id of [p.slId, p.exitId]) if (id) { try { await this.d.cancel(token, id); } catch { /* may be complete */ } }
      const done = orders.find((o) => (o.order_id === p.slId || o.order_id === p.exitId) && o.status === "COMPLETE");
      this.fill(p, p.qty, done?.average_price ?? this.lastOf(p), "reconciled (flat at broker)");
    }
    for (const k of [...this.flatSeen.keys()]) if (!flat.has(k)) this.flatSeen.delete(k);
  }

  // ---------- every second ----------
  async poll() {
    this.ensureDay();
    const cfg = this.cfgFn();
    const now = this.d.now();
    const t = istParts(now);
    const m = this.modeNow();
    const token = this.d.token();

    for (const p of [...this.st.positions]) if (!p.live && p.state === "entering" && now.getTime() - p.entryT > cfg.entryTimeoutSec * 1000) {
      this.st.positions = this.st.positions.filter((x) => x !== p);
      this.log("info", `paper ${isL(p) ? "buy" : "short"} for ${p.symbol} not filled in 2 minutes at ${p.limit}: cancelled, trade skipped`, p.symbol);
    }
    // 6.7 square-off, manual square-off, mode switch.
    const late = t.minutes >= cfg.timeExit;
    for (const p of [...this.st.positions]) {
      if (p.state === "entering") continue;
      const why = m.flatten ? "manual square-off" : late ? "square-off 15:10" : p.live !== m.live && m.mode !== "off" ? "mode switch" : "";
      if (why && !p.wantAll) p.wantAll = why;
      if (!p.live && p.wantAll) this.fill(p, p.qty, this.closePx(p), p.wantAll);
    }
    if (m.flatten) { writeControl(this.d.dir(), { flatten: false, paused: true }); this.log("risk", "Square-off requested: closing everything and pausing new entries."); }

    if (token && (this.st.positions.some((p) => p.live) || this.st.unsure?.length)) {
      if (this.d.liveBalance && now.getTime() - this.lastBal > 30_000) { this.lastBal = now.getTime(); try { this.brokerFree = await this.d.liveBalance(token); } catch { /* keep last */ } }
      if (late) for (const p of this.st.positions) if (p.live && p.state === "entering") p.entryT = Math.min(p.entryT, now.getTime() - cfg.entryTimeoutSec * 1000 - 1);
      let orders: Order[] = [];
      try { orders = await this.d.orders(token); } catch (e) { this.log("warn", `orders: ${(e as Error).message}`); }
      if (orders.length || !this.st.positions.some((p) => p.live)) {
        this.noteManual(orders);
        await this.syncLive(token, orders);
        await this.executeLive(orders);
        await this.reconcile(token, orders);
      }
    } else if (m.live && token && this.d.liveBalance && now.getTime() - this.lastBal > 60_000) {
      this.lastBal = now.getTime(); try { this.brokerFree = await this.d.liveBalance(token); } catch { /* keep last */ }
    }
    if (m.live && token && now.getTime() - this.lastManual > 20_000) {
      this.lastManual = now.getTime();
      try { this.noteManual(await this.d.orders(token)); } catch { /* next time */ }
    }
    this.snapshot(m, cfg);
    this.save();
  }

  private snapshot(m: { mode: Mode; live: boolean; paused: boolean }, cfg: BCfg) {
    const k = this.key(m.live);
    const pl = this.pnl(m.live);
    const peak = Math.max(this.st.peak?.[k] ?? 0, pl.day); (this.st.peak ??= {})[k] = peak;
    const last: Record<string, number> = {}, flow: Record<string, { buyPct: number }> = {};
    for (const p of this.st.positions) {
      const tk = this.last.get(p.token); last[p.symbol] = tk?.last ?? p.entry;
      if (tk && tk.totBuy + tk.totSell > 0) flow[p.symbol] = { buyPct: Math.round((tk.totBuy / (tk.totBuy + tk.totSell)) * 100) };
    }
    this.st.snapshot = {
      engine: "breakout", t: this.d.now().toISOString(), mode: m.mode, paused: m.paused, cautious: false, why: this.why, flow, last,
      pnl: { ...pl, peak: r2(peak) }, halted: this.st.stoppedMsg[k] ?? (m.live ? this.st.blocked : undefined),
      watching: this.uni.size, killLoss: r2((cfg.capital * cfg.dayLossPct) / 100), budget: this.budget(m.live, cfg),
      feed: { connected: this.feed.connected, lastTickSecAgo: this.feed.lastTickMs ? Math.round((this.d.now().getTime() - this.feed.lastTickMs) / 1000) : null },
    };
  }

  /** After the close: save the order list and a day summary to the database, once. */
  async afterClose() {
    this.ensureDay();
    if (!this.d.persist || this.st.archived) return;
    const token = this.d.token(); if (!token) return;
    try {
      await this.d.persist.orders(this.st.date, await this.d.orders(token));
      for (const k of ["paper", "live"] as const) {
        const tr = this.st.trades.filter((x) => x.live === (k === "live"));
        if (!tr.length) continue;
        await this.d.persist.summary(this.st.date, k, r2(tr.reduce((a, x) => a + x.pnl, 0)), tr.length, tr.filter((x) => x.pnl > 0).length, `breakout rules${this.st.stoppedMsg[k] ? `; ${this.st.stoppedMsg[k]}` : ""}`);
      }
      this.st.archived = true; this.save();
      this.log("info", "Day archived to the database.");
    } catch (e) { this.log("warn", `archive failed: ${(e as Error).message}`); }
  }
}
