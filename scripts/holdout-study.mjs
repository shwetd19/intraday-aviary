// Do the bots' entries hold up on months no earlier test looked at? Every liquid stock, 1-minute candles (scripts/fetch-minute.mjs 6).
//   node scripts/holdout-study.mjs <research/minute dir>
// The rules and the three periods below were written down BEFORE the first run: UNSEEN (before Jun 23 2026), SEEN (Jun 23 - Dec 17, used by
// analysis/EDGE_STUDY.md), LATEST (from Dec 18). Net % per trade after charges and 0.05% slippage each way; (t) treats a day as one sample.
import fs from "node:fs"; import path from "node:path"; import zlib from "node:zlib"; import os from "node:os";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
const SEEN = "2026-06-23", LATEST = "2026-12-18";
const fees = (b, s) => { const br = Math.min(20, b * 3e-4) + Math.min(20, s * 3e-4), ex = (b + s) * 3.07e-5; return br + s * 2.5e-4 + ex + (b + s) * 1e-6 + b * 3e-5 + 0.18 * (br + ex); };
// one trade: enter at the open of candle i (minutes from 09:15); returns net % at slippage 0.05 and 0.15
function trade(m, from, sg, { stop = 2, trail = 2, tight = 5, tightTo = 1 } = {}) {
  let i = 0; while (i < m.length && m[i].i < from) i++;
  if (i >= m.length - 1 || m[i].i > from + 3 || (m[i].h === m[i].l && m[i + 1].h === m[i + 1].l)) return null; // frozen at a circuit: no fill
  const p = m[i].o; let best = p, x = 0, k;
  for (; i < m.length; i++) { k = m[i]; if (k.i >= 355) { x = k.o; break; }
    let st = p * (1 - (sg * stop) / 100);
    if (trail) { const tr = tight && sg * (best / p - 1) * 100 >= tight ? tightTo : trail, z = best * (1 - (sg * tr) / 100); st = sg > 0 ? Math.max(st, z) : Math.min(st, z); }
    if (sg > 0 ? k.l <= st : k.h >= st) { x = sg > 0 ? Math.min(k.o, st) : Math.max(k.o, st); break; }
    best = sg > 0 ? Math.max(best, k.h) : Math.min(best, k.l); }
  x ||= m.at(-1).c;
  const net = (sl) => { const a = p * (1 + (sg * sl) / 100), b = x * (1 - (sg * sl) / 100), q = 10000 / a; return sg * (b / a - 1) * 100 - fees((sg > 0 ? a : b) * q, (sg > 0 ? b : a) * q) / 100; };
  return { n: net(0.05), n15: net(0.15), out: k.i };
}
if (!isMainThread) {
  const { ROOT, chunks, syms } = workerData, out = [];
  const HOLD = { trail: 0 }, TIGHT = { tight: 3 };
  for (const s of syms) {
    let cur = "", m = [], prev = 0, pval = 0; const v5 = [];
    const flush = () => {
      if (m.length < 30) { m = []; return; }
      const open = m[0].o, w = m.filter((k) => k.i < 5), val5 = w.reduce((a, k) => a + k.c * k.v, 0), vol5 = w.reduce((a, k) => a + k.v, 0);
      if (prev >= 20 && prev <= 5000 && pval >= 1e7 && m[0].i === 0 && w.length >= 3) {
        const gap = (open / prev - 1) * 100, c5 = w.at(-1).c, red = c5 < open, rv = v5.length >= 10 ? vol5 / Math.max(1, v5.reduce((a, b) => a + b, 0) / v5.length) : 0;
        const add = (id, from, sg, o) => { const r = trade(m, from, sg, o); if (r) out.push([id, cur, s, r.n, r.n15, val5, from, r.out]); };
        if (Math.abs(gap) < 25 && val5 >= 5e6) {
          add("control: short anything liquid 09:20", 5, -1);
          if (red) add("control: short any red first 5 min", 5, -1);
          if (gap >= 3 && gap <= 19 && red) { add("GAP FADE as running", 5, -1); add("gap fade, 2% stop, hold to 15:10", 5, -1, HOLD); add("gap fade, 3% stop + trail", 5, -1, { stop: 3, trail: 3, tight: 0 }); if (rv >= 3) add("gap fade + volume 3x", 5, -1); if (rv >= 10) add("gap fade + volume 10x", 5, -1); }
          if (gap >= 1 && gap < 3 && red && rv >= 3) add("gap 1-3% red, volume 3x, short", 5, -1);
          if (rv >= 10) { const lo = Math.min(...w.map((k) => k.l)), hi = Math.max(...w.map((k) => k.h));
            const a = m.find((k) => k.i >= 5 && k.i < 120 && k.c < lo); if (a) add("volume 10x, breaks first-5m low, short", a.i + 1, -1);
            const b = m.find((k) => k.i >= 5 && k.i < 120 && k.c > hi); if (b) { add("volume 10x, breaks first-5m high, long", b.i + 1, 1); add("same long, 2% stop, hold to 15:10", b.i + 1, 1, HOLD); } }
        }
        // "Your way" without the book check: 5%+ on the day, 1%+ in 5 minutes, within 1% of the day's extreme, busy; up to 3 entries
        for (const sg of [1, -1]) { let hi = 0, lo = 1e9, cv = 0, pv = 0, busy = 0, cnt = 0;
          for (let i = 0; i < m.length && cnt < 3; i++) { const k = m[i]; hi = Math.max(hi, k.h); lo = Math.min(lo, k.l); cv += k.v; pv += k.v * k.c;
            if (k.i < 5 || k.i >= 315 || i < 5 || k.i < busy) continue; const ch = (k.c / prev - 1) * 100 * sg; if (ch < 5 || ch > 18) continue;
            if ((k.c / m[i - 5].c - 1) * 100 * sg < 1 || pv < 2e7 || k.v * k.c < 5e5 || (sg > 0 ? k.c < hi * 0.99 || k.c < pv / cv : k.c > lo * 1.01 || k.c > pv / cv)) continue;
            const r = trade(m, k.i + 1, sg, TIGHT); if (!r) continue; cnt++; busy = r.out + 1; out.push([sg > 0 ? "YOUR WAY no book, long" : "YOUR WAY no book, short", cur, s, r.n, r.n15, k.v * k.c, k.i + 1, r.out]); } }
      }
      prev = m.at(-1).c; pval = m.reduce((a, k) => a + k.c * k.v, 0); v5.push(vol5); if (v5.length > 14) v5.shift(); m = [];
    };
    for (const c of chunks) { const f = path.join(ROOT, c, s + ".csv.gz"); if (!fs.existsSync(f)) continue;
      for (const l of zlib.gunzipSync(fs.readFileSync(f)).toString().split("\n")) { if (!l) continue; const d = l.slice(0, 10); if (d !== cur) { flush(); cur = d; }
        const p = l.split(","), i = +l.slice(11, 13) * 60 + +l.slice(14, 16) - 555; if (i >= 0 && i < 375) m.push({ i, o: +p[1], h: +p[2], l: +p[3], c: +p[4], v: +p[5] }); } }
    flush();
  }
  parentPort.postMessage(out);
} else {
  const ROOT = process.argv[2], chunks = fs.readdirSync(ROOT).filter((x) => /^\d+$/.test(x)).sort((a, b) => b - a);
  const syms = [...new Set(chunks.flatMap((c) => fs.readdirSync(path.join(ROOT, c)).map((f) => f.replace(".csv.gz", ""))))], N = Math.max(1, Math.min(6, os.cpus().length - 2));
  const all = (await Promise.all(Array.from({ length: N }, (_, i) => new Promise((ok, no) => { const w = new Worker(new URL(import.meta.url), { workerData: { ROOT, chunks, syms: syms.filter((_, j) => j % N === i) } }); w.on("message", ok); w.on("error", no); })))).flat();
  const days = [...new Set(all.map((x) => x[1]))].sort(); console.log(`${syms.length} stocks, ${days.length} days ${days[0]}..${days.at(-1)}`);
  const st = (E, c = 3) => { if (!E.length) return "-".padStart(20); const by = new Map(); for (const e of E) { const b = by.get(e[1]) ?? by.set(e[1], [0, 0]).get(e[1]); b[0] += e[c]; b[1]++; } const mu = E.reduce((a, e) => a + e[c], 0) / E.length; let z = 0; for (const [a, k] of by.values()) z += (a - k * mu) ** 2; return `${mu >= 0 ? "+" : ""}${mu.toFixed(2)} (${(mu / (Math.sqrt(z) / E.length)).toFixed(1)}) n${E.length}`.padStart(20); };
  const P = [["UNSEEN", (d) => d < SEEN], ["SEEN", (d) => d >= SEEN && d < LATEST], ["LATEST", (d) => d >= LATEST]];
  console.log("".padEnd(42), ...P.map((p) => p[0].padStart(20)), "UNSEEN slip .15%".padStart(20));
  for (const id of [...new Set(all.map((x) => x[0]))].sort()) { const E = all.filter((x) => x[0] === id); console.log(id.padEnd(42), ...P.map(([, f]) => st(E.filter((x) => f(x[1])))), st(E.filter((x) => x[1] < SEEN), 4)); }
  console.log("\nMax 5 a day, most traded first, Rs 10,000 each:");
  for (const id of ["GAP FADE as running", "gap fade, 2% stop, hold to 15:10", "gap fade + volume 3x", "volume 10x, breaks first-5m low, short"]) for (const [n, f] of P) {
    const D = new Map(days.filter(f).map((d) => [d, []])); for (const x of all) if (x[0] === id && D.has(x[1])) D.get(x[1]).push(x);
    const per = [...D.values()].map((v) => v.sort((a, b) => b[5] - a[5]).slice(0, 5).reduce((a, x) => a + x[3] * 100, 0)); let eq = 0, pk = 0, dd = 0; for (const v of per) { eq += v; pk = Math.max(pk, eq); dd = Math.max(dd, pk - eq); }
    console.log(id.padEnd(42), n.padEnd(7), `Rs ${eq.toFixed(0)} in ${per.length} days, Rs ${(eq / Math.max(1, per.length)).toFixed(0)}/day, green ${per.filter((v) => v > 0).length} red ${per.filter((v) => v < 0).length}, worst day ${Math.min(...per).toFixed(0)}, worst stretch -${dd.toFixed(0)}`); }
  const M = {}; for (const x of all) if (x[0] === "GAP FADE as running") (M[x[1].slice(0, 7)] ??= []).push(x[3]); console.log("\nGap fade by month:", Object.entries(M).sort().map(([k, v]) => `${k} ${(v.reduce((a, b) => a + b, 0) / v.length).toFixed(2)} (n${v.length})`).join(" | "));
}
