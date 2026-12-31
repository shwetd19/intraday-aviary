// Does any entry signal have an edge bigger than its costs? Event study on 1-minute candles of EVERY liquid stock (scripts/fetch-minute.mjs).
//   node scripts/edge-study.mjs <research/minute dir>
// Each signal: at most the first one per stock and day; entry at the next minute's open. Returns are GROSS % in the trade's direction (no
// slippage, no charges); a trade needs about +0.21% to break even (0.106% charges + 0.05% slippage each way). t = day-clustered t-value
// (days, not trades, are the independent samples; |t| > 3 is interesting when this many things are tried). OLD = first 2/3 of the days, NEW = the rest.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
const ROOT = process.argv[2], COST = 0.21, N = 375;
const chunks = fs.readdirSync(ROOT).filter((x) => /^\d+$/.test(x)).sort((a, b) => b - a);
const syms = [...new Set(chunks.flatMap((c) => fs.readdirSync(path.join(ROOT, c)).map((f) => f.replace(".csv.gz", ""))))].sort();
function load(sym) {
  const days = new Map();
  for (const c of chunks) {
    const f = path.join(ROOT, c, sym + ".csv.gz"); if (!fs.existsSync(f)) continue;
    for (const l of zlib.gunzipSync(fs.readFileSync(f)).toString().split("\n")) {
      if (!l) continue; const p = l.split(","), d = l.slice(0, 10), i = +l.slice(11, 13) * 60 + +l.slice(14, 16) - 555;
      if (i < 0 || i >= N) continue;
      let D = days.get(d); if (!D) days.set(d, (D = { d, o: new Float64Array(N), h: new Float64Array(N), l: new Float64Array(N), c: new Float64Array(N), v: new Float64Array(N) }));
      D.o[i] = +p[1]; D.h[i] = +p[2]; D.l[i] = +p[3]; D.c[i] = +p[4]; D.v[i] = +p[5];
    }
  }
  const out = [...days.values()].sort((a, b) => (a.d < b.d ? -1 : 1));
  for (const D of out) { // minutes without a trade: flat at the last price
    let last = 0; for (let i = 0; i < N && !last; i++) last = D.o[i];
    D.val = 0; D.vol = 0;
    for (let i = 0; i < N; i++) { if (!D.c[i]) D.o[i] = D.h[i] = D.l[i] = D.c[i] = last; last = D.c[i]; D.val += D.c[i] * D.v[i]; D.vol += D.v[i]; }
  }
  return out;
}
// pass 1: the market (average % change from yesterday's close of all stocks, per minute)
const mkt = new Map();
const each = (fn) => { for (const s of syms) { const days = load(s); for (let k = 1; k < days.length; k++) { const D = days[k], prev = days[k - 1].c[N - 1]; if (!prev || Math.abs(D.o[0] / prev - 1) > 0.25 || days[k - 1].val < 1e7 || prev < 20 || prev > 5000) continue; fn(s, days, k, D, prev); } } };
each((s, days, k, D, prev) => { let M = mkt.get(D.d); if (!M) mkt.set(D.d, (M = { n: 0, r: new Float64Array(N) })); M.n++; for (let i = 0; i < N; i++) M.r[i] += (D.c[i] / prev - 1) * 100; });
for (const [d, M] of mkt) { if (M.n < 200) { mkt.delete(d); continue; } for (let i = 0; i < N; i++) M.r[i] /= M.n; }
const dates = [...mkt.keys()].sort(), cut = dates[Math.floor((dates.length * 2) / 3)];
console.log(`${syms.length} stocks, ${dates.length} days ${dates[0]}..${dates.at(-1)}; OLD before ${cut}, NEW from it`);

const END = 355; // 15:10
const EX = ["3m", "15m", "60m", "15:10", "2%trail", "2%stop->15:10", "1%stop/3%tgt", "1%trail", "0.5%trail", "2%stop/4%tgt"];
function exits(D, e, sg) {
  const p = D.o[e], r = (px) => sg * (px / p - 1) * 100, at = (i) => r(D.c[Math.min(END, i)]);
  const out = [at(e + 2), at(e + 14), at(e + 59), at(END)];
  let best = p, tr = null, st = null, tg = null, t1 = null, t5 = null, g4 = null;
  for (let j = e; j <= END; j++) {
    const adv = sg > 0 ? D.l[j] : D.h[j], fav = sg > 0 ? D.h[j] : D.l[j], worse = (x) => (sg > 0 ? Math.min(D.o[j], x) : Math.max(D.o[j], x)), hit = (x) => (sg > 0 ? adv <= x : adv >= x);
    const T = best * (1 - sg * (r(best) >= 5 ? 0.01 : 0.02)), S2 = p * (1 - sg * 0.02), S1 = p * (1 - sg * 0.01);
    if (tr === null && hit(T)) tr = r(worse(T));
    if (st === null && hit(S2)) st = r(worse(S2));
    if (tg === null) { if (hit(S1)) tg = r(worse(S1)); else if (r(fav) >= 3) tg = 3; }
    if (t1 === null && hit(best * (1 - sg * 0.01))) t1 = r(worse(best * (1 - sg * 0.01)));
    if (t5 === null && hit(best * (1 - sg * 0.005))) t5 = r(worse(best * (1 - sg * 0.005)));
    if (g4 === null) { if (hit(S2)) g4 = r(worse(S2)); else if (r(fav) >= 4) g4 = 4; }
    best = sg > 0 ? Math.max(best, fav) : Math.min(best, fav);
  }
  const c = at(END); out.push(tr ?? c, st ?? c, tg ?? c, t1 ?? c, t5 ?? c, g4 ?? c); return out;
}
const ev = {}; // signal -> events
const cross = new Map(); // date -> rows at 10:00 for ranking
each((s, days, k, D, prev) => {
  const M = mkt.get(D.d); if (!M || k < 11) return;
  const hist = days.slice(Math.max(0, k - 20), k), H = hist.length;
  const advol = hist.reduce((a, x) => a + x.vol, 0) / H; if (!advol) return;
  const slot = (a, b) => { let t = 0; for (const x of hist) for (let i = a; i < b; i++) t += x.v[i]; return t / H; };
  const seen = {};
  const fire = (name, i, sg, extra = {}) => {
    if (seen[name] || i + 1 > 340) return; const e = i + 1;
    if (!D.v[e] || D.h[i] === D.l[i] && D.h[e] === D.l[e]) return; // nobody trading / locked at the circuit
    seen[name] = 1; (ev[name] ??= []).push({ d: D.d, s, i, sg, x: exits(D, e, sg), m: M.r[i], m5: M.r[i] - M.r[Math.max(0, i - 30)], ...extra });
  };
  const or = slot(0, 5); let v5 = 0; for (let i = 0; i < 5; i++) v5 += D.v[i]; const orv = or ? v5 / or : 0;
  let orH = 0, orL = Infinity; for (let i = 0; i < 5; i++) { orH = Math.max(orH, D.h[i]); orL = Math.min(orL, D.l[i]); }
  const orUp = D.c[4] > D.o[0], gap = (D.o[0] / prev - 1) * 100, yH = Math.max(...days[k - 1].h), yL = Math.min(...days[k - 1].l);
  let hi = 0, lo = Infinity, pv = 0, vv = 0, wasHigh = false, wasLow = false, hi5 = 0, lo5 = Infinity;
  for (let i = 0; i < 345; i++) {
    const c = D.c[i], o = D.o[i]; hi = Math.max(hi, D.h[i]); lo = Math.min(lo, D.l[i]);
    pv += ((D.h[i] + D.l[i] + c) / 3) * D.v[i]; vv += D.v[i]; const vw = vv ? pv / vv : c, chg = (c / prev - 1) * 100, val = vv * vw;
    const liq = val >= 2e7;
    if (liq && i >= 5 && i < 285) {
      if (chg >= 4 && chg <= 18 && c >= hi * 0.995 && c > vw && c > o) fire("Hold: up 4%+ at day high", i, 1);
      if (chg <= -4 && chg >= -18 && c <= lo * 1.005 && c < vw && c < o) fire("short: down 4%+ at day low", i, -1);
      if (chg <= -7 && chg >= -18 && c <= lo * 1.005 && c < vw && c < o) fire("short: down 7%+ at day low", i, -1);
      const m1 = (c / D.c[i - 1] - 1) * 100, vr = D.v[i] / (vv / (i + 1));
      if (m1 >= 3 && vr >= 3 && chg >= 4) fire("Jump 3%/1m vol3x, up 4%+", i, 1);
      if (m1 >= 2 && vr >= 5) fire("Jump 2%/1m vol5x, any", i, 1);
      if (m1 <= -2 && vr >= 5) fire("Drop 2%/1m vol5x, any (short)", i, -1);
      const r5 = (c / D.c[Math.max(0, i - 5)] - 1) * 100, r15 = i >= 15 ? (c / D.c[i - 15] - 1) * 100 : 0;
      // a discretionary trader's pattern: a stock already high on the gainers list and moving up again right now
      if (chg >= 5 && chg <= 18 && r5 >= 1 && c >= hi * 0.997 && c > vw) fire("screener gainer 5%+, +1% in 5m, at high", i, 1);
      if (chg >= 8 && chg <= 18 && r5 >= 1 && c >= hi * 0.997 && c > vw) fire("screener gainer 8%+, +1% in 5m, at high", i, 1);
      if (chg <= -5 && chg >= -18 && r5 <= -1 && c <= lo * 1.003 && c < vw) fire("screener loser 5%+, -1% in 5m, at low (short)", i, -1);
      if ((r5 >= 1.5 || r5 <= -1.5 || r15 >= 3 || r15 <= -3) && i >= 15) { // the START of a move: not far from yesterday's close yet, volume far above this time of day
        let v5n = 0; for (let j = i - 4; j <= i; j++) v5n += D.v[j]; const nv = slot(i - 4, i + 1), big = nv > 0 && v5n >= 5 * nv;
        if (big && r5 >= 1.5 && chg < 4 && c > vw) fire("move starts: +1.5% in 5m, vol 5x, long", i, 1);
        if (big && r5 <= -1.5 && chg > -4 && c < vw) fire("move starts: -1.5% in 5m, vol 5x, short", i, -1);
        if (big && r15 >= 3 && c > vw && chg < 12) fire("strong move: +3% in 15m, vol 5x, long", i, 1);
        if (big && r15 <= -3 && c < vw && chg > -12) fire("strong move: -3% in 15m, vol 5x, short", i, -1);
      }
      if (chg >= 4) wasHigh = true; if (chg <= -4) wasLow = true;
      if (wasHigh && i > 30 && chg >= 2 && D.l[i] <= vw * 1.002 && c > vw && c > o) fire("pullback to avg price, was up 4%+", i, 1);
      if (wasLow && i > 30 && chg <= -2 && D.h[i] >= vw * 0.998 && c < vw && c < o) fire("bounce to avg price, was down 4%+ (short)", i, -1);
      if (c > yH * 1.001 && D.c[i - 1] <= yH * 1.001 && vv / advol > 0.5) fire("cross yesterday's high, big volume", i, 1);
      if (c < yL * 0.999 && D.c[i - 1] >= yL * 0.999 && vv / advol > 0.5) fire("cross yesterday's low, big volume (short)", i, -1);
    }
    if (i >= 5 && i < 120 && v5 * D.c[4] >= 2.5e6) {
      if (orv >= 3 && orUp && D.h[i] > orH) fire("ORB 5m, first-5m volume 3x, long", i, 1, { orv });
      if (orv >= 3 && !orUp && D.l[i] < orL) fire("ORB 5m, first-5m volume 3x, short", i, -1, { orv });
      if (orv >= 10 && orUp && D.h[i] > orH) fire("ORB 5m, first-5m volume 10x, long", i, 1, { orv });
      if (orv >= 10 && !orUp && D.l[i] < orL) fire("ORB 5m, first-5m volume 10x, short", i, -1, { orv });
    }
    if (i % 5 === 4) { // breakout bot, 5-minute candles
      const a = i - 4; let h = 0, l = Infinity, v = 0; for (let j = a; j <= i; j++) { h = Math.max(h, D.h[j]); l = Math.min(l, D.l[j]); v += D.v[j]; }
      const R = h - l, op = D.o[a];
      if (i >= 14 && i <= 315 && R > 0 && Math.abs(chg) <= 7 && advol * prev >= 3e7) {
        const L = c > hi5 && c > op && c >= h - 0.3 * R && c > vw && (c - l) / c <= 0.02, S = c < lo5 && c < op && c <= l + 0.3 * R && c < vw && (h - c) / c <= 0.02;
        if (L || S) { const nv = slot(a, i + 1), vx = nv ? v / nv : 0; if (vx >= 5) fire(L ? "Breakout bot long" : "Breakout bot short", i, L ? 1 : -1, { vx }); }
      }
      hi5 = Math.max(hi5, h); lo5 = Math.min(lo5, l);
    }
    if (i === 4 && gap >= 3 && v5 * c >= 5e6) fire(orUp ? "gap up 3%+, first 5m green, long" : "gap up 3%+, first 5m red, short", i, orUp ? 1 : -1);
    if (i === 4 && gap <= -3 && v5 * c >= 5e6) fire(orUp ? "gap down 3%+, first 5m green, long" : "gap down 3%+, first 5m red, short", i, orUp ? 1 : -1);
    for (const T of [45, 105]) if (i === T && liq && D.v[i + 1]) { const key = D.d + "|" + T; (cross.get(key) ?? cross.set(key, []).get(key)).push({ d: D.d, s, i, chg, rv: vv / advol, xl: exits(D, i + 1, 1), xs: exits(D, i + 1, -1), m: M.r[i], m5: 0 }); }
  }
});
for (const [key, rows] of cross) { const T = key.endsWith("|45") ? "10:00" : "11:00";
  rows.sort((a, b) => b.chg - a.chg);
  for (const r of rows.filter((r) => r.chg < 18).slice(0, 5)) (ev[`${T} top 5 gainers, long`] ??= []).push({ ...r, sg: 1, x: r.xl });
  for (const r of rows.filter((r) => r.chg > -18).slice(-5)) (ev[`${T} top 5 losers, short`] ??= []).push({ ...r, sg: -1, x: r.xs });
  rows.sort((a, b) => b.rv - a.rv); for (const r of rows.slice(0, 5)) { const L = r.chg > 0; (ev[`${T} top 5 unusual volume, with the move`] ??= []).push({ ...r, sg: L ? 1 : -1, x: L ? r.xl : r.xs }); }
}
fs.writeFileSync(path.join(ROOT, "..", "events.json"), JSON.stringify({ dates, cut, ev }));
export const stat = (E, j) => { const by = new Map(); for (const e of E) { const b = by.get(e.d) ?? by.set(e.d, [0, 0]).get(e.d); b[0] += e.x[j]; b[1]++; }
  const mean = E.reduce((a, e) => a + e.x[j], 0) / (E.length || 1); let s = 0; for (const [a, n] of by.values()) s += (a - n * mean) ** 2; return { n: E.length, mean, t: mean / (Math.sqrt(s) / (E.length || 1) || 1) }; };
const f = (x) => (x >= 0 ? "+" : "") + x.toFixed(2);
console.log("\nGROSS % per trade (t) · needs about +0.21 to break even; below -0.21 the OPPOSITE trade would pay\n" + "signal".padEnd(46) + "n".padStart(6) + " " + EX.map((x) => x.padStart(14)).join(""));
for (const name of Object.keys(ev).sort()) {
  const E = ev[name]; for (const [tag, S] of [["OLD", E.filter((e) => e.d < cut)], ["NEW", E.filter((e) => e.d >= cut)]])
    console.log((tag === "OLD" ? name : "").padEnd(42) + tag + String(S.length).padStart(7) + " " + EX.map((_, j) => { const q = stat(S, j); return `${f(q.mean)} (${q.t.toFixed(1)})`.padStart(14); }).join(""));
}
