import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Quote } from "./kite";
import { istParts } from "./ist";
import { fees } from "./fees";

/**
 * "Lab": paper-only experiments that never place orders.
 *  1) Exit-rule shadows: every real entry is replayed under alternative exit rules so we can see
 *     which rule would have earned more on the SAME entries.
 *  2) Post-exit tracker: what the price did for 60 minutes after each real exit.
 */

export type VCfg = {
  name: string;
  stopPct: number; // initial stop below entry
  beAt: number; // % gain at which the stop moves to breakeven
  trailStart: number; // % gain at which trailing starts
  trail1: number; trail4: number; trail7: number; // trail distance below the high (widens as gain grows)
  flow: null | { ticks: number; slipPct: number }; // early exit when sellers dominate the book
  timeStopMin: number | null;
  partial: null | { atPct: number; frac: number }; // sell this fraction at this gain, ride the rest
  bail?: null | { minMin: number; lossPct: number; dimb: number; ticks: number }; // leave early when a losing trade looks weak
  sharp?: { pct: number; secs: number }; // leave at once when the price drops this % from its recent high within this many seconds
  target?: number; // take profit at this % gain and free the money for the next trade
};

const base = { stopPct: 1, beAt: 1, trailStart: 1.5, trail1: 1, trail4: 1.5, trail7: 2, timeStopMin: 40, partial: null, bail: null } as const;

export const VARIANTS: VCfg[] = [
  { ...base, name: "V0 live rules", flow: { ticks: 4, slipPct: 0.3 } },
  { ...base, name: "V1 no early exit", flow: null },
  { name: "V2 ride to close", stopPct: 1.5, beAt: 1.5, trailStart: 2.5, trail1: 1.5, trail4: 2, trail7: 2.5, flow: null, timeStopMin: null, partial: null },
  { ...base, name: "V3 slower early exit", flow: { ticks: 8, slipPct: 0.5 } },
  // Your idea: if a trade is already down 0.4% after 3+ minutes and sellers are leaning on it, leave before the stop.
  { ...base, name: "V5 leave early when weak", flow: { ticks: 4, slipPct: 0.3 }, bail: { minMin: 3, lossPct: 0.4, dimb: -0.2, ticks: 3 } },
  // Idea: react to a sudden fall at once (a big seller or news), without waiting 20 seconds of sell-heavy book.
  { ...base, name: "V6 leave on sharp drop", flow: { ticks: 4, slipPct: 0.3 }, sharp: { pct: 0.6, secs: 60 } },
  // Idea: take a small profit fast and recycle the money into the next trade.
  { ...base, name: "V7 take profit +1.5%", flow: { ticks: 4, slipPct: 0.3 }, target: 1.5 },
  { ...base, name: "V8 take profit +2.5%", flow: { ticks: 4, slipPct: 0.3 }, target: 2.5 },
  { name: "V4 half at +1.5% then ride", stopPct: 1, beAt: 1, trailStart: 2.5, trail1: 1.5, trail4: 2, trail7: 2.5, flow: null, timeStopMin: null, partial: { atPct: 1.5, frac: 0.5 } },
];

type SP = {
  id: string; variant: string; symbol: string; entry: number; qty: number; qtyOpen: number; entryT: number;
  high: number; stop: number; weak: number; soft?: number; partialDone: boolean; legs: { qty: number; px: number }[];
  live: boolean; feat?: unknown; rvol?: number | null; vol?: number; recent?: { t: number; p: number }[];
};
export type ShadowResult = { variant: string; symbol: string; qty: number; entry: number; exit: number; pnl: number; fees: number; reason: string; entryT: string; exitT: string; live: boolean; feat?: unknown; rvol?: number | null };
export type PostRec = { symbol: string; reason: string; pnl: number; exitPrice: number; exitT: number; hi: number; lo: number; p5?: number; p15?: number; p30?: number; p60?: number; live: boolean };

type LabState = { date: string; shadows: SP[]; results: ShadowResult[]; post: PostRec[]; donePost: PostRec[] };

export type LabPersist = {
  shadowTrade(r: ShadowResult & { date: string; strategy: string }): Promise<void>;
  postExit(r: PostRec & { date: string }): Promise<void>;
};

const WICK_PCT = 0.15;
const r2 = (x: number) => Math.round(x * 100) / 100;
const tickFloor = (p: number) => r2(Math.floor(p / 0.05 + 1e-9) * 0.05);

export type StepResult = { exit?: { px: number; reason: string }; partial?: { px: number; qty: number } };

/** One 5-second evaluation of one shadow position under one variant. Pure function (easy to test). */
export function step(sp: SP, v: VCfg, q: Quote | undefined, nowMs: number, eod: boolean): StepResult {
  const last = q?.last_price;
  if (!last) return {};
  sp.high = Math.max(sp.high, last);
  const bq = (q?.depth?.buy ?? []).reduce((a, d) => a + d.quantity, 0);
  const sq = (q?.depth?.sell ?? []).reduce((a, d) => a + d.quantity, 0);
  const dimb = bq + sq > 0 ? (bq - sq) / (bq + sq) : 0;
  sp.weak = dimb <= -0.5 ? sp.weak + 1 : 0;
  if (v.bail) sp.soft = dimb <= v.bail.dimb ? (sp.soft ?? 0) + 1 : 0;
  const bid = q?.depth?.buy?.[0]?.price ?? last * 0.9995;

  // Raise the stop (never lowers).
  if (sp.high >= sp.entry * (1 + v.beAt / 100)) {
    let ns = sp.entry * 1.001;
    if (sp.high >= sp.entry * (1 + v.trailStart / 100)) {
      const dist = sp.high >= sp.entry * 1.07 ? v.trail7 : sp.high >= sp.entry * 1.04 ? v.trail4 : v.trail1;
      ns = Math.max(ns, sp.high * (1 - dist / 100));
    }
    sp.stop = Math.max(sp.stop, tickFloor(ns));
  }

  if (eod) return { exit: { px: bid, reason: "end of day" } };
  // A real stop order fires on ANY trade at the stop price, but we only see a price sample every 5 seconds, so a brief dip
  // can slip between samples (day 1: SUVEN's real stop fired, the replay never saw the dip). Treat "within 0.15% of the stop" as hit.
  if (last <= sp.stop * (1 + WICK_PCT / 100)) return { exit: { px: Math.min(last, sp.stop), reason: "stop" } };
  if (v.partial && !sp.partialDone) {
    const lvl = sp.entry * (1 + v.partial.atPct / 100);
    if (last >= lvl) return { partial: { px: r2(lvl), qty: Math.max(1, Math.floor(sp.qty * v.partial.frac)) } };
  }
  if (last >= sp.entry * 1.15) return { exit: { px: last, reason: "safety cap" } };
  if (v.bail && (sp.soft ?? 0) >= v.bail.ticks && nowMs - sp.entryT >= v.bail.minMin * 60_000 && last <= sp.entry * (1 - v.bail.lossPct / 100)) return { exit: { px: bid, reason: "early warning" } };
  if (v.sharp) {
    const r = (sp.recent ??= []);
    r.push({ t: nowMs, p: last });
    while (r.length && nowMs - r[0].t > v.sharp.secs * 1000) r.shift();
    if (nowMs - sp.entryT >= 30_000 && last <= Math.max(...r.map((x) => x.p)) * (1 - v.sharp.pct / 100)) return { exit: { px: bid, reason: "sharp drop" } };
  }
  if (v.target && last >= sp.entry * (1 + v.target / 100)) return { exit: { px: bid, reason: "take profit" } };
  if (v.flow && sp.weak >= v.flow.ticks && nowMs - sp.entryT >= 60_000 && last <= sp.high * (1 - v.flow.slipPct / 100)) return { exit: { px: bid, reason: "early exit" } };
  if (v.timeStopMin && (nowMs - sp.entryT) / 60000 >= v.timeStopMin && last < sp.entry * 1.003) return { exit: { px: last, reason: "time stop" } };
  return {};
}

export function settle(sp: SP, finalPx: number): { pnl: number; fees: number; exit: number } {
  const legs = [...sp.legs, { qty: sp.qtyOpen, px: finalPx }].filter((l) => l.qty > 0);
  let gross = 0, fee = 0, qtyTot = 0, val = 0;
  for (const l of legs) { gross += (l.px - sp.entry) * l.qty; fee += fees(sp.entry * l.qty, l.px * l.qty); qtyTot += l.qty; val += l.px * l.qty; }
  return { pnl: r2(gross - fee), fees: r2(fee), exit: r2(val / (qtyTot || 1)) };
}

export class Lab {
  private st: LabState;
  private lastQ: Record<string, Quote> = {};
  private dir: string;
  private persist?: LabPersist;
  private rvolFor?: (symbol: string, volume: number, minutes: number) => number | null;
  private minutes = 0;

  constructor(dir: string, date: string, persist?: LabPersist, rvolFor?: (symbol: string, volume: number, minutes: number) => number | null) {
    this.dir = dir; this.persist = persist; this.rvolFor = rvolFor;
    this.st = this.load(date);
  }

  private file(date: string) { return path.join(this.dir, `lab-${date}.json`); }
  private load(date: string): LabState {
    try { return JSON.parse(readFileSync(this.file(date), "utf8")); } catch { return { date, shadows: [], results: [], post: [], donePost: [] }; }
  }
  private save() { mkdirSync(this.dir, { recursive: true }); writeFileSync(this.file(this.st.date), JSON.stringify(this.st)); }

  symbols(): string[] {
    return [...new Set([...this.st.shadows.map((s) => s.symbol), ...this.st.post.map((p) => p.symbol)])];
  }

  /** Called when the real bot opens a position (live or paper). */
  entry(e: { symbol: string; entry: number; qty: number; t: number; feat?: unknown; live: boolean }) {
    const date = istParts(new Date(e.t)).date;
    if (date !== this.st.date) { this.st = this.load(date); }
    const vol = this.lastQ[`NSE:${e.symbol}`]?.volume;
    const rvol = vol && this.rvolFor ? this.rvolFor(e.symbol, vol, this.minutes) : null;
    for (const v of VARIANTS) {
      this.st.shadows.push({
        id: `${v.name}|${e.symbol}|${e.t}`, variant: v.name, symbol: e.symbol, entry: e.entry, qty: e.qty, qtyOpen: e.qty, entryT: e.t,
        high: e.entry, stop: tickFloor(e.entry * (1 - v.stopPct / 100)), weak: 0, partialDone: false, legs: [], live: e.live, feat: e.feat, rvol, vol,
      });
    }
    this.save();
  }

  /** Called when the real bot closes a position. Starts the 60-minute after-exit tracker. */
  exit(e: { symbol: string; exit: number; t: number; reason: string; pnl: number; live: boolean }) {
    this.st.post.push({ symbol: e.symbol, reason: e.reason, pnl: e.pnl, exitPrice: e.exit, exitT: e.t, hi: e.exit, lo: e.exit, live: e.live });
    this.save();
  }

  tick(q: Record<string, Quote>, nowMs: number, minutes: number) {
    const date = istParts(new Date(nowMs)).date;
    if (date !== this.st.date) this.st = this.load(date);
    this.lastQ = q; this.minutes = minutes;
    const eod = minutes >= 15 * 60 + 10;

    const keep: SP[] = [];
    for (const sp of this.st.shadows) {
      const v = VARIANTS.find((x) => x.name === sp.variant)!;
      const res = step(sp, v, q[`NSE:${sp.symbol}`], nowMs, eod);
      if (res.partial) {
        sp.legs.push({ qty: res.partial.qty, px: res.partial.px });
        sp.qtyOpen -= res.partial.qty; sp.partialDone = true;
        sp.stop = Math.max(sp.stop, tickFloor(sp.entry * 1.001));
      }
      if (res.exit || sp.qtyOpen <= 0) {
        const fin = settle(sp, res.exit?.px ?? sp.entry);
        const r: ShadowResult = { variant: sp.variant, symbol: sp.symbol, qty: sp.qty, entry: r2(sp.entry), exit: fin.exit, pnl: fin.pnl, fees: fin.fees, reason: res.exit?.reason ?? "closed", entryT: new Date(sp.entryT).toISOString(), exitT: new Date(nowMs).toISOString(), live: sp.live, feat: sp.feat, rvol: sp.rvol };
        this.st.results.push(r);
        this.persist?.shadowTrade({ ...r, date, strategy: "exit-variants" }).catch((e) => console.error("db shadow:", (e as Error).message));
      } else keep.push(sp);
    }
    this.st.shadows = keep;

    const stillPost: PostRec[] = [];
    for (const p of this.st.post) {
      const last = q[`NSE:${p.symbol}`]?.last_price;
      const mins = (nowMs - p.exitT) / 60000;
      if (last) {
        p.hi = Math.max(p.hi, last); p.lo = Math.min(p.lo, last);
        if (mins >= 5 && p.p5 === undefined) p.p5 = last;
        if (mins >= 15 && p.p15 === undefined) p.p15 = last;
        if (mins >= 30 && p.p30 === undefined) p.p30 = last;
        if (mins >= 60 && p.p60 === undefined) p.p60 = last;
      }
      if (mins >= 60 || minutes >= 15 * 60 + 25) {
        this.st.donePost.push(p);
        this.persist?.postExit({ ...p, date }).catch((e) => console.error("db post-exit:", (e as Error).message));
      } else stillPost.push(p);
    }
    this.st.post = stillPost;
    this.save();
  }
}

/** Read-only summary for the UI. */
export function labSummary(dir: string, date: string) {
  let st: LabState | null = null;
  try { st = JSON.parse(readFileSync(path.join(dir, `lab-${date}.json`), "utf8")); } catch {}
  const byVariant = VARIANTS.map((v) => {
    const rs = (st?.results ?? []).filter((r) => r.variant === v.name);
    return { variant: v.name, trades: rs.length, wins: rs.filter((r) => r.pnl > 0).length, net: r2(rs.reduce((a, r) => a + r.pnl, 0)), open: (st?.shadows ?? []).filter((s) => s.variant === v.name).length };
  });
  const posts = [...(st?.donePost ?? []), ...(st?.post ?? [])].map((p) => {
    const pct = (x?: number) => (x === undefined ? null : r2(((x - p.exitPrice) / p.exitPrice) * 100));
    return { symbol: p.symbol, reason: p.reason, pnl: p.pnl, exitPrice: p.exitPrice, bestAfterPct: pct(p.hi), worstAfterPct: pct(p.lo), after30Pct: pct(p.p30), after60Pct: pct(p.p60), done: p.p60 !== undefined };
  });
  return { byVariant, posts };
}
