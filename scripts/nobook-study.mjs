// Replays the Magpie paper bot on 1-minute candles of every liquid stock, and variants of it.
//   node scripts/nobook-study.mjs <research/minute dir> [mis.json]
// Signal on a candle close, entry at the NEXT candle's open + slippage. Exits checked candle by candle (stop before new highs).
// Portfolio: up to 5 open trades (Rs 50,000 buying power / 5, smaller when Zerodha gives less than 5x), max 3 entries per stock.
import fs from "node:fs"; import path from "node:path"; import zlib from "node:zlib";
const ROOT = process.argv[2], MIS = process.argv[3] ? JSON.parse(fs.readFileSync(process.argv[3], "utf8")) : null;
const chunks = fs.readdirSync(ROOT).filter((x) => /^(\d+|r)$/.test(x)).sort((a, b) => (a === "r" ? 1 : b === "r" ? -1 : b - a));
const syms = [...new Set(chunks.flatMap((c) => fs.readdirSync(path.join(ROOT, c)).map((f) => f.replace(".csv.gz", ""))))];
const fees = (b, s) => { const br = Math.min(20, b * 0.0003) + Math.min(20, s * 0.0003), ex = (b + s) * 0.0000307; return br + s * 0.00025 + ex + (b + s) * 1e-6 + b * 0.00003 + 0.18 * (br + ex); };
const SLIP = Number(process.env.SLIP ?? 0.05) / 100;

const BASE = { minChg: 5, maxChg: 18, mv5: 1, near: 1, from: Number(process.env.FROM ?? 560), to: 870, dayVal: 2e7, minVal: 5e5, stop: 2, trail: 2, tightAfter: 3, tight: 1,
  longs: true, shorts: true, maxEntries: 3, cooldown: 1, timeMin: 0, timeGain: 0, be: 0, maxHold: 0, room: 1.5 };
const V = {
  "A live bot (base)": {},
  "time stop: out after 15 min unless +0.5%": { timeMin: 15, timeGain: 0.5 },
  "time stop: out after 30 min unless in profit": { timeMin: 30, timeGain: 0 },
  "time stop: out after 60 min unless in profit": { timeMin: 60, timeGain: 0 },
  "breakeven: stop to entry once +1%": { be: 1 },
  "breakeven: stop to entry once +1.5%": { be: 1.5 },
  "entries to 11:00": { to: 660 }, "entries to 12:00": { to: 720 }, "entries to 13:00": { to: 780 },
  "entries from 09:30": { from: 570 },
  "day value Rs 5 Cr+": { dayVal: 5e7 }, "day value Rs 10 Cr+": { dayVal: 1e8 },
  "last-minute value Rs 10 lakh+": { minVal: 1e6 }, "last-minute value Rs 25 lakh+": { minVal: 2.5e6 },
  "longs only": { shorts: false }, "shorts only": { longs: false },
  "1 entry per stock": { maxEntries: 1 },
  "move 5-10% only": { maxChg: 10 }, "move 7%+ only": { minChg: 7 },
  "rise 2% in 5 min": { mv5: 2 },
  "stop 1.5%, trail 1.5%": { stop: 1.5, trail: 1.5 }, "stop 1%, trail 1%": { stop: 1, trail: 1 },
  "trail 1% once +2%": { tightAfter: 2 }, "no tighter trail": { tightAfter: 99 },
  "COMBO to 11:00, longs, 1 entry/stock": { to: 660, shorts: false, maxEntries: 1 },
  "COMBO to 11:00, longs, 1/stock, trail 1% at +2%": { to: 660, shorts: false, maxEntries: 1, tightAfter: 2 },
  "COMBO to 10:30, longs, 1/stock, Rs 10 Cr+": { to: 630, shorts: false, maxEntries: 1, dayVal: 1e8 },
  "COMBO to 11:00, 1/stock, move 5-10%": { to: 660, maxEntries: 1, maxChg: 10 },
};
for (const k in V) V[k] = { ...BASE, ...V[k] };
const names = Object.keys(V);
const cand = Object.fromEntries(names.map((n) => [n, []])); // per variant: trades before the portfolio limit
const dset = new Set();

function simStock(s, d, m, prev) {
  const lev = MIS ? (MIS[s] ?? 0) : 5; if (MIS && !(lev > 1.05)) return;
  const n = m.length; const hi = [], lo = [], vw = [], val = []; let H = 0, L = 1e12, pv = 0, vv = 0;
  for (let i = 0; i < n; i++) { H = Math.max(H, m[i].h); L = Math.min(L, m[i].l); pv += m[i].c * m[i].v; vv += m[i].v; hi[i] = H; lo[i] = L; vw[i] = vv ? pv / vv : m[i].c; val[i] = pv; }
  const up = prev * 1.2, dn = prev * 0.8; // circuit (band not known here: 20% assumed)
  for (const name of names) {
    const C = V[name]; let i = 5, entries = 0, nextOk = 0;
    while (i < n - 1 && entries < C.maxEntries) {
      const k = m[i], t = k.i; if (t > C.to) break;
      let side = 0;
      if (t >= C.from && t >= nextOk && val[i] >= C.dayVal && k.c * k.v >= C.minVal) {
        const chg = (k.c / prev - 1) * 100, mv = (k.c / m[i - 5].c - 1) * 100;
        if (C.longs && chg >= C.minChg && chg <= C.maxChg && mv >= C.mv5 && k.c >= hi[i] * (1 - C.near / 100) && k.c > vw[i] && (up - k.c) / k.c * 100 >= C.room) side = 1;
        else if (C.shorts && -chg >= C.minChg && -chg <= C.maxChg && -mv >= C.mv5 && k.c <= lo[i] * (1 + C.near / 100) && k.c < vw[i] && (k.c - dn) / k.c * 100 >= C.room) side = -1;
      }
      if (!side) { i++; continue; }
      entries++;
      const e = m[i + 1], p = e.o * (1 + side * SLIP); let best = p, x = null, j = i + 1, why = "";
      for (; j < n; j++) {
        const q = m[j], g = side * (best / p - 1) * 100, tr = g >= C.tightAfter ? C.tight : C.trail;
        let st = side > 0 ? Math.max(p * (1 - C.stop / 100), best * (1 - tr / 100)) : Math.min(p * (1 + C.stop / 100), best * (1 + tr / 100));
        if (C.be && g >= C.be) st = side > 0 ? Math.max(st, p * 1.0015) : Math.min(st, p * 0.9985);
        if (side > 0 ? q.l <= st : q.h >= st) { x = side > 0 ? Math.min(q.o, st) : Math.max(q.o, st); why = st === p * (1 - side * C.stop / 100) ? "stop" : "trail"; break; }
        best = side > 0 ? Math.max(best, q.h) : Math.min(best, q.l);
        if (side > 0 ? q.c >= up * 0.995 : q.c <= dn * 1.005) { x = q.c; why = "circuit"; break; }
        const held = q.i - e.i, now = side * (q.c / p - 1) * 100;
        if (C.timeMin && held >= C.timeMin && now < C.timeGain) { x = q.c; why = "time"; break; }
        if (q.i >= 835) { x = q.c; why = "15:10"; break; }
      }
      if (x == null) { j = n - 1; x = m[n - 1].c; why = "15:10"; }
      x *= 1 - side * SLIP;
      const alloc = 10000 * Math.min(1, lev / 5), qty = Math.floor(alloc / p); if (qty >= 1) {
        const bv = side > 0 ? p * qty : x * qty, sv = side > 0 ? x * qty : p * qty, net = sv - bv - fees(bv, sv);
        cand[name].push({ s, d, side, in: e.i, out: m[j].i, net, pct: (net / (p * qty)) * 100, why, chg: (m[i].c / prev - 1) * 100 * side });
      }
      nextOk = m[j].i + C.cooldown; i = j + 1;
    }
  }
}

for (const s of syms) {
  let prev = 0, cur = "", m = [];
  const flush = () => { if (m.length > 20 && prev >= 20 && prev <= 5000) { dset.add(cur); simStock(s, cur, m, prev); } if (m.length) prev = m[m.length - 1].c; m = []; };
  const seen = new Set();
  for (const c of chunks) { const f = path.join(ROOT, c, s + ".csv.gz"); if (!fs.existsSync(f)) continue;
    for (const l of zlib.gunzipSync(fs.readFileSync(f)).toString().split("\n")) { if (!l) continue; const d = l.slice(0, 10); if (d !== cur) { if (seen.has(d)) continue; flush(); cur = d; seen.add(d); }
      const p = l.split(","), i = +l.slice(11, 13) * 60 + +l.slice(14, 16); if (i >= 555 && i < 930) m.push({ i, o: +p[1], h: +p[2], l: +p[3], c: +p[4], v: +p[5] }); } }
  flush();
}

const dates = [...dset].sort(), cut = dates[Math.floor(dates.length / 2)];
function portfolio(T) { // up to 5 at once, first come first served (same minute: most moved first)
  const by = {}; for (const t of T) (by[t.d] ??= []).push(t); const out = [];
  for (const d of Object.keys(by)) { const open = []; for (const t of by[d].sort((a, b) => a.in - b.in || b.chg - a.chg)) {
    for (let k = open.length - 1; k >= 0; k--) if (open[k].out <= t.in) open.splice(k, 1);
    if (open.length >= 5 || open.some((o) => o.s === t.s)) continue; open.push(t); out.push(t); } }
  return out;
}
function stats(T) {
  const days = {}; for (const d of dates) days[d] = 0; for (const t of T) days[t.d] += t.net;
  const per = Object.values(days), tot = per.reduce((a, b) => a + b, 0); let eq = 0, pk = 0, dd = 0; for (const v of per) { eq += v; pk = Math.max(pk, eq); dd = Math.max(dd, pk - eq); }
  const half = (f) => { const X = T.filter(f); return X.length ? (X.reduce((a, t) => a + t.pct, 0) / X.length).toFixed(2) : "-"; };
  const m = T.reduce((a, t) => a + t.pct, 0) / T.length; let z = 0; const bd = {}; for (const t of T) { (bd[t.d] ??= [0, 0]); bd[t.d][0] += t.pct; bd[t.d][1]++; } for (const [a, k] of Object.values(bd)) z += (a - k * m) ** 2;
  return `${String(T.length).padStart(5)} tr  net/trade ${(m >= 0 ? "+" : "") + m.toFixed(2)}% (t ${(m / (Math.sqrt(z) / T.length)).toFixed(1)})  1st half ${half((t) => t.d < cut)} 2nd ${half((t) => t.d >= cut)}  Rs/day ${(tot / per.length).toFixed(0).padStart(4)}  green ${per.filter((v) => v > 0).length} red ${per.filter((v) => v < 0).length}  worst day ${Math.min(...per).toFixed(0)}  worst stretch -${dd.toFixed(0)}  wins ${(100 * T.filter((t) => t.net > 0).length / T.length).toFixed(0)}%`;
}
console.log(`${syms.length} stocks, ${dates.length} days ${dates[0]}..${dates.at(-1)}; 2nd half from ${cut}; Rs 10,000 cash x5; NET after charges and ${SLIP * 100}% slippage each way`);
const P = {}; for (const n of names) { P[n] = portfolio(cand[n]); console.log(n.padEnd(44), stats(P[n])); }
const A = P["A live bot (base)"];
console.log("\nlive-bot replay, by exit reason:"); for (const w of ["stop", "trail", "circuit", "15:10", "time"]) { const X = A.filter((t) => t.why === w); if (X.length) console.log(`  ${w.padEnd(8)} n${X.length} avg ${(X.reduce((a, t) => a + t.pct, 0) / X.length).toFixed(2)}% total Rs ${X.reduce((a, t) => a + t.net, 0).toFixed(0)}`); }
console.log("by entry hour:"); for (let h = 9; h <= 14; h++) { const X = A.filter((t) => Math.floor(t.in / 60) === h); if (X.length) console.log(`  ${h}:xx n${X.length} avg ${(X.reduce((a, t) => a + t.pct, 0) / X.length).toFixed(2)}% total Rs ${X.reduce((a, t) => a + t.net, 0).toFixed(0)}`); }
console.log("by hold time:"); for (const [a, b] of [[0, 5], [5, 15], [15, 30], [30, 60], [60, 120], [120, 999]]) { const X = A.filter((t) => t.out - t.in >= a && t.out - t.in < b); if (X.length) console.log(`  ${a}-${b} min n${X.length} avg ${(X.reduce((s, t) => s + t.pct, 0) / X.length).toFixed(2)}% total Rs ${X.reduce((s, t) => s + t.net, 0).toFixed(0)}`); }
console.log("by side:"); for (const sd of [1, -1]) { const X = A.filter((t) => t.side === sd); console.log(`  ${sd > 0 ? "long " : "short"} ${stats(X)}`); }
console.log("last days:"); for (const d of dates.slice(-6)) { const X = A.filter((t) => t.d === d); console.log(`  ${d} n${X.length} Rs ${X.reduce((a, t) => a + t.net, 0).toFixed(0)}`); }
const M = {}; for (const t of A) (M[t.d.slice(0, 7)] ??= []).push(t.net); console.log("by month Rs:", Object.entries(M).map(([k, v]) => `${k} ${v.reduce((a, b) => a + b, 0).toFixed(0)} (${v.length})`).join(" | "));
