import { appendFileSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import path from "node:path";
import type { Quote } from "./kite";

/**
 * Data recorder (paper-only, never affects trading). Every watchlist refresh we already have the full order book of the whole
 * market in memory; here we keep the interesting part so the order-book rules can be tested properly on past days:
 *   depth-DATE.jsonl   one line per stock per refresh: price, volume, VWAP, top-5 bids/asks, whole-book totals
 *   market-DATE.jsonl  one line per refresh: market breadth (how many liquid stocks are up / down)
 * Files live in the data folder (./data on the server) and the last 14 days are kept.
 */
const r2 = (x: number) => Math.round(x * 100) / 100;
let pruned = "";

export type Breadth = { n: number; up: number; down: number; up3: number; down3: number; medianChg: number };

export function breadthOf(chgs: number[]): Breadth {
  const s = [...chgs].sort((a, b) => a - b);
  return {
    n: s.length, up: s.filter((c) => c > 0).length, down: s.filter((c) => c < 0).length,
    up3: s.filter((c) => c >= 3).length, down3: s.filter((c) => c <= -3).length, medianChg: s.length ? r2(s[Math.floor(s.length / 2)]) : 0,
  };
}

export function recordScan(dir: string, date: string, atIso: string, items: { s: string; q: Quote; chg: number }[], breadth: Breadth) {
  if (process.env.TRADER_RECORD === "false") return;
  try {
    mkdirSync(dir, { recursive: true });
    const lines = items.map(({ s, q, chg }) => JSON.stringify({
      t: atIso, s, p: q.last_price, chg: r2(chg), v: q.volume, vw: q.average_price, tb: q.buy_quantity, ts: q.sell_quantity,
      b: (q.depth?.buy ?? []).map((d) => [d.price, d.quantity]), a: (q.depth?.sell ?? []).map((d) => [d.price, d.quantity]),
    }));
    if (lines.length) appendFileSync(path.join(dir, `depth-${date}.jsonl`), lines.join("\n") + "\n");
    appendFileSync(path.join(dir, `market-${date}.jsonl`), JSON.stringify({ t: atIso, ...breadth }) + "\n");
    if (pruned !== date) {
      pruned = date;
      const cutoff = new Date(Date.parse(date) - 14 * 86400_000).toISOString().slice(0, 10);
      for (const f of readdirSync(dir)) {
        const m = /^(?:depth|market|basket)-(\d{4}-\d{2}-\d{2})\./.exec(f);
        if (m && m[1] < cutoff) { try { unlinkSync(path.join(dir, f)); } catch {} }
      }
    }
  } catch (e) { console.error("recorder:", (e as Error).message); }
}
