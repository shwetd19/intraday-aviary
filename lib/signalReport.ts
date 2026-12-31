import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { dataDir } from "./tokenStore";

type Row = { t: string; s: string; p: number; imb: number; dimb: number };

const HORIZONS = [5, 15, 30];
const BUCKETS: [string, number, number][] = [
  ["sell-heavy (< -0.3)", -2, -0.3],
  ["balanced", -0.3, 0.3],
  ["buy-heavy (> 0.3)", 0.3, 2],
];

/** Forward return after 5/15/30 min, bucketed by order-book imbalance. */
export function report() {
  let files: string[] = [];
  try { files = readdirSync(dataDir()).filter((f) => f.startsWith("signals-") && f.endsWith(".jsonl")); } catch {}
  const bySym = new Map<string, (Row & { ms: number })[]>();
  let rows = 0;
  for (const f of files) {
    for (const line of readFileSync(path.join(dataDir(), f), "utf8").split("\n")) {
      if (!line) continue;
      const r: Row = JSON.parse(line);
      const key = f + r.s; // do not join across days
      const a = bySym.get(key) ?? [];
      a.push({ ...r, ms: Date.parse(r.t) });
      bySym.set(key, a);
      rows++;
    }
  }
  const out: { signal: string; bucket: string; horizonMin: number; n: number; avgFwdPct: number; upPct: number }[] = [];
  for (const signal of ["imb", "dimb"] as const) {
    for (const [name, lo, hi] of BUCKETS) {
      for (const h of HORIZONS) {
        const fwd: number[] = [];
        for (const arr of bySym.values()) {
          let j = 0;
          for (let i = 0; i < arr.length; i++) {
            const v = arr[i][signal];
            if (v < lo || v >= hi) continue;
            while (j < arr.length && arr[j].ms < arr[i].ms + h * 60000) j++;
            if (j >= arr.length) break;
            fwd.push((arr[j].p / arr[i].p - 1) * 100);
          }
        }
        const n = fwd.length;
        out.push({
          signal: signal === "imb" ? "total book" : "top-5 depth",
          bucket: name, horizonMin: h, n,
          avgFwdPct: n ? Math.round((fwd.reduce((a, b) => a + b, 0) / n) * 1000) / 1000 : 0,
          upPct: n ? Math.round((fwd.filter((x) => x > 0).length / n) * 1000) / 10 : 0,
        });
      }
    }
  }
  return { files: files.length, rows, buckets: out };
}
