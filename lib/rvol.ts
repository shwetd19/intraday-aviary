import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Rough cumulative share of a normal day's volume traded by this IST minute-of-day (U-shaped). Approximation. */
const KNOTS: [number, number][] = [[555, 0], [570, 0.1], [600, 0.19], [630, 0.26], [660, 0.32], [720, 0.43], [780, 0.53], [840, 0.63], [900, 0.8], [930, 1]];

export function sessionFraction(minutes: number): number {
  if (minutes >= 930) return 1;
  for (let i = 1; i < KNOTS.length; i++) {
    const [m1, f1] = KNOTS[i];
    if (minutes <= m1) { const [m0, f0] = KNOTS[i - 1]; return Math.max(0.04, f0 + ((minutes - m0) / (m1 - m0)) * (f1 - f0)); }
  }
  return 1;
}

/** Relative volume: today's volume so far vs the volume we'd normally expect by now (14-day average day). */
export function rvolOf(volumeSoFar: number, adv: number | undefined, minutes: number): number | null {
  if (!adv || adv <= 0) return null;
  return Math.round((volumeSoFar / (adv * sessionFraction(minutes))) * 100) / 100;
}

/** Caches each stock's 14-day average daily volume, fetching slowly in the background (one at a time). */
export class AdvCache {
  private adv = new Map<string, number>();
  private queue: string[] = [];
  private queued = new Set<string>();
  private old = new Set<string>(); // values carried over from an earlier day, still to be refreshed
  private failedAt = new Map<string, number>();
  private busy = false;
  lastError = "";
  failures = 0;
  private saved = 0;
  private dir: string;
  private date: string;
  private fetchAdv: (symbol: string) => Promise<number | null>;

  constructor(dir: string, date: string, fetchAdv: (symbol: string) => Promise<number | null>) {
    this.dir = dir; this.date = date; this.fetchAdv = fetchAdv;
    try { for (const [k, v] of Object.entries(JSON.parse(readFileSync(this.file(), "utf8")) as Record<string, number>)) this.adv.set(k, v); } catch {}
    // Warm start: a 14-day average barely changes overnight, so use the latest earlier file until each stock is refreshed.
    try {
      const prev = readdirSync(dir).filter((f) => /^adv-\d{4}-\d{2}-\d{2}\.json$/.test(f) && f < `adv-${date}.json`).sort().pop();
      if (prev) for (const [k, v] of Object.entries(JSON.parse(readFileSync(path.join(dir, prev), "utf8")) as Record<string, number>)) if (!this.adv.has(k)) { this.adv.set(k, v); this.old.add(k); }
    } catch {}
  }
  private file() { return path.join(this.dir, `adv-${this.date}.json`); }
  private persist() { mkdirSync(this.dir, { recursive: true }); writeFileSync(this.file(), JSON.stringify(Object.fromEntries(this.adv))); }

  get(symbol: string) { return this.adv.get(symbol); }
  size() { return this.adv.size; }
  pending() { return this.queue.length; }

  want(symbols: string[]) {
    for (const s of symbols) {
      if ((this.adv.has(s) && !this.old.has(s)) || this.queued.has(s) || this.queue.length >= 500) continue;
      if (Date.now() - (this.failedAt.get(s) ?? 0) < 600_000) continue;
      this.queue.push(s); this.queued.add(s);
    }
  }

  /** Process one symbol. Called on a timer (keeps well under Zerodha's historical-data rate limit). */
  async work() {
    if (this.busy) return;
    const s = this.queue.shift();
    if (!s) return;
    this.busy = true;
    try {
      const v = await this.fetchAdv(s);
      if (v && v > 0) { this.adv.set(s, v); this.old.delete(s); } else { this.failedAt.set(s, Date.now()); this.failures++; this.lastError ||= "no history returned"; }
    } catch (e) { this.failedAt.set(s, Date.now()); this.failures++; this.lastError = (e as Error).message.slice(0, 120); }
    finally {
      this.queued.delete(s); this.busy = false;
      if (++this.saved % 25 === 0) { try { this.persist(); } catch {} }
    }
  }
}
