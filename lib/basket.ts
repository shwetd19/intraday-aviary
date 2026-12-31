import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fees } from "./fees";
import { istParts } from "./ist";
import { labPersist } from "./db";
import { dataDir } from "./tokenStore";
import type { ScanRow } from "./scanCache";

/**
 * Paper "basket" test (never places orders). Question it answers with ~100-200 samples per day instead of ~10 trades:
 * of the stocks in the 1-5% band at 9:30, how many keep going, which features pick the ones that run, and which exit style
 * (no stop / 1% stop / 3% stop / 3% stop + trail) is best? Prices are sampled at each watchlist refresh (every ~3 min), so
 * stops are rough. Each stock is notionally bought for about Rs 1,000 with real Zerodha charges deducted.
 */
export const BASKET_VARIANTS = [
  { id: "B0", label: "hold to close, no stop" },
  { id: "B1", label: "1% stop, hold to close" },
  { id: "B3", label: "3% stop, hold to close" },
  { id: "BT", label: "3% stop, trail 2% once +2%" },
  { id: "BR", label: "ratchet: lock +0.4% at +1%, +1.2% at +2%, trail 1.5% beyond +3%" },
  { id: "BP", label: "sell half at +1.5%, rest: breakeven stop then trail 2%" },
] as const;
type VId = (typeof BASKET_VARIANTS)[number]["id"];

type Exit = { px: number; reason: string; t: number };
export type BRec = {
  s: string; entry: number; t: number; chg: number; tcr: number; rvol: number | null; vwapDist: number | null; dimb: number | null; spr: number | null;
  hi: number; lo: number; last: number; r15?: number; r60?: number; half?: number; exits: Partial<Record<VId, Exit>>;
};
type BState = { date: string; formed: boolean; skipped?: string; formedAt?: number; breadth?: unknown; recs: BRec[]; closed: boolean; saved: boolean };

const CLOSE_MIN = 15 * 60 + 8;
const NOTIONAL = 1000;
const r2 = (x: number) => Math.round(x * 100) / 100;
const file = (dir: string, date: string) => path.join(dir, `basket-${date}.json`);

function load(dir: string, date: string): BState {
  try { const s = JSON.parse(readFileSync(file(dir, date), "utf8")) as BState; if (s.date === date) return s; } catch {}
  return { date, formed: false, recs: [], closed: false, saved: false };
}

const qtyOf = (entry: number) => Math.max(1, Math.floor(NOTIONAL / entry));
const pnlOf = (r: BRec, px: number) => { const q = qtyOf(r.entry); return r2(q * (px - r.entry) - fees(q * r.entry, q * px)); };
const retOf = (r: BRec, px: number) => ((px - r.entry) / r.entry) * 100;

export class Basket {
  private st: BState;
  constructor(private dir: string, private date: string, private rvol: (s: string, vol: number, mins: number) => number | null, private minTurnoverCr: number) {
    this.st = load(dir, date);
  }
  private save() { try { mkdirSync(this.dir, { recursive: true }); writeFileSync(file(this.dir, this.date), JSON.stringify(this.st)); } catch {} }

  /** Called after every watchlist refresh with the whole liquid market. */
  onScan(rows: ScanRow[], nowMs: number, minutes: number, breadth: unknown) {
    const st = this.st;
    if (st.closed || minutes < 9 * 60 + 15 || !rows.length) return;
    const now = istParts(new Date(nowMs));
    if (!st.formed && !st.skipped) {
      if (minutes < 9 * 60 + 30) return;
      if (minutes > 9 * 60 + 45) { st.skipped = "server started after 9:45, so no fair 9:30 basket today"; this.save(); return; }
      const band = rows
        .filter((r) => r.chg >= 1 && r.chg <= 5 && !r.nearCircuit && r.tcr >= this.minTurnoverCr && r.avg && r.p >= r.avg)
        .sort((a, b) => b.tcr - a.tcr).slice(0, 200);
      st.recs = band.map((r) => ({
        s: r.s, entry: r.p, t: nowMs, chg: r.chg, tcr: r.tcr, rvol: this.rvol(r.s, r.vol, minutes),
        vwapDist: r.avg ? r2(((r.p - r.avg) / r.avg) * 100) : null, dimb: r.dimb ?? null, spr: r.spr ?? null,
        hi: r.p, lo: r.p, last: r.p, exits: {},
      }));
      st.formed = true; st.formedAt = nowMs; st.breadth = breadth;
      this.save();
      return;
    }
    if (!st.formed) return;
    const px = new Map(rows.map((r) => [r.s, r.p]));
    const eod = minutes >= CLOSE_MIN;
    for (const rec of st.recs) {
      const p = px.get(rec.s);
      if (!p) { if (!eod) continue; }
      const last = p ?? rec.last;
      rec.last = last; rec.hi = Math.max(rec.hi, last); rec.lo = Math.min(rec.lo, last);
      const held = (nowMs - rec.t) / 60000;
      if (rec.r15 === undefined && held >= 15) rec.r15 = r2(retOf(rec, last));
      if (rec.r60 === undefined && held >= 60) rec.r60 = r2(retOf(rec, last));
      const stopFor = (v: VId): number | null => {
        if (v === "B0") return null;
        if (v === "B1") return rec.entry * 0.99;
        if (v === "B3") return rec.entry * 0.97;
        if (v === "BR") {
          const e = rec.entry;
          return Math.max(e * 0.985, rec.hi >= e * 1.01 ? e * 1.004 : 0, rec.hi >= e * 1.02 ? e * 1.012 : 0, rec.hi >= e * 1.03 ? rec.hi * 0.985 : 0);
        }
        if (v === "BP") {
          const e = rec.entry;
          return rec.half === undefined ? e * 0.99 : Math.max(e * 1.001, rec.hi >= e * 1.03 ? rec.hi * 0.98 : 0);
        }
        return Math.max(rec.entry * 0.97, rec.hi >= rec.entry * 1.02 ? rec.hi * 0.98 : 0);
      };
      if (rec.half === undefined && last >= rec.entry * 1.015 && !rec.exits.BP) rec.half = last;
      for (const v of BASKET_VARIANTS) {
        if (rec.exits[v.id]) continue;
        const stop = stopFor(v.id);
        // BP: half was sold at +1.5%, so the final price is the average of the two halves.
        const blend = (px: number) => (v.id === "BP" && rec.half !== undefined ? (rec.half + px) / 2 : px);
        if (stop !== null && last <= stop) rec.exits[v.id] = { px: blend(last), reason: "stop", t: nowMs };
        else if (eod) rec.exits[v.id] = { px: blend(last), reason: "close", t: nowMs };
      }
    }
    if (eod) { st.closed = true; this.persist(now.date); }
    this.save();
  }

  private async persist(date: string) {
    if (this.st.saved) return;
    this.st.saved = true; this.save();
    for (const rec of this.st.recs) for (const v of BASKET_VARIANTS) {
      const ex = rec.exits[v.id]; if (!ex) continue;
      const q = qtyOf(rec.entry);
      try {
        await labPersist.shadowTrade({
          date, strategy: "basket", variant: v.id, symbol: rec.s, qty: q, entry: rec.entry, exit: ex.px, pnl: pnlOf(rec, ex.px),
          fees: r2(fees(q * rec.entry, q * ex.px)), reason: ex.reason, entryT: new Date(rec.t).toISOString(), exitT: new Date(ex.t).toISOString(),
          live: false, feat: { chg: rec.chg, tcr: rec.tcr, vwapDist: rec.vwapDist, dimb: rec.dimb, spr: rec.spr, r15: rec.r15, r60: rec.r60, hi: rec.hi, lo: rec.lo }, rvol: rec.rvol,
        });
      } catch (e) { console.error("basket save:", (e as Error).message); }
    }
  }
}

// ---- summary (read from the saved file, so the page works from any process) ------------------------------
function stats(recs: BRec[], v: VId) {
  const rows = recs.map((r) => { const ex = r.exits[v]; const px = ex ? ex.px : r.last; return { ret: retOf(r, px), pnl: pnlOf(r, px) }; });
  const n = rows.length;
  const sorted = rows.map((x) => x.ret).sort((a, b) => a - b);
  return {
    n, wins: rows.filter((x) => x.pnl > 0).length,
    avgRet: n ? r2(rows.reduce((a, x) => a + x.ret, 0) / n) : 0,
    medRet: n ? r2(sorted[Math.floor(n / 2)]) : 0,
    net: r2(rows.reduce((a, x) => a + x.pnl, 0)),
  };
}

export function basketSummary(dir: string, date: string) {
  const st = load(dir, date);
  if (!st.formed) return { formed: false, note: st.skipped ?? "Waiting for 9:30 to pick the basket", variants: [], groups: [], n: 0, final: false };
  const recs = st.recs;
  const variants = BASKET_VARIANTS.map((v) => ({ id: v.id, label: v.label, ...stats(recs, v.id) }));
  const split = (name: string, f: (r: BRec) => boolean) => ({ name, ...stats(recs.filter(f), "B0") });
  const groups = [
    split("Volume 3x+ normal", (r) => r.rvol !== null && r.rvol >= 3),
    split("Volume 1x-3x normal", (r) => r.rvol !== null && r.rvol >= 1 && r.rvol < 3),
    split("Volume under 1x normal", (r) => r.rvol !== null && r.rvol < 1),
    split("Volume unknown", (r) => r.rvol === null),
    split("Up 1-2.5% at 9:30", (r) => r.chg < 2.5),
    split("Up 2.5-5% at 9:30", (r) => r.chg >= 2.5),
    split("Buy-heavy book (≥0.25)", (r) => r.dimb !== null && r.dimb >= 0.25),
    split("Not buy-heavy", (r) => r.dimb === null || r.dimb < 0.25),
    split("Very high turnover (≥ ₹30 Cr)", (r) => r.tcr >= 30),
  ].filter((g) => g.n > 0);
  // How much of the best price do we ever keep? (average best price reached vs where the stock was at the last check)
  const n = recs.length;
  const runUp = { avgBestPct: r2(recs.reduce((a, r) => a + retOf(r, r.hi), 0) / n), avgNowPct: r2(recs.reduce((a, r) => a + retOf(r, r.last), 0) / n), over2: recs.filter((r) => retOf(r, r.hi) >= 2).length };
  return { formed: true, note: "", n, final: st.closed, breadth: st.breadth, variants, groups, runUp };
}
