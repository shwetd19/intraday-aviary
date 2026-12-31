// Offline replay of the momentum rules on 1-minute candles of the day's big movers (from scripts/fetch-movers.mjs).
//   node scripts/replay-momentum.mjs <research dir>
// What it CAN test: which stocks qualify on price (up 4%+, at the day high, above VWAP, relative volume), and every exit rule.
// What it CANNOT test: the order-book / trade-flow "bulk buying" check (needs live ticks), so entries here are a superset.
// Fills: entry at the next minute's open + 0.05%; stops/trails at the trigger price - 0.05%, checked against the minute's
// low before its high (pessimistic). Charges: Zerodha intraday (same formula as lib/fees.ts).
import fs from "node:fs";
import path from "node:path";

const DIR = process.argv[2];
const fees = (b, s) => { const br = Math.min(20, b * 0.0003) + Math.min(20, s * 0.0003), ex = (b + s) * 0.0000307; return br + s * 0.00025 + ex + (b + s) * 1e-6 + b * 0.00003 + 0.18 * (br + ex); };
const mm = (hhmm) => +hhmm.slice(0, 2) * 60 + +hhmm.slice(3, 5);
let SLIP = 0.0005;

const daily = JSON.parse(fs.readFileSync(path.join(DIR, "daily-all.json"), "utf8"));
const files = fs.readdirSync(DIR).filter((f) => /^movers-.*\.jsonl$/.test(f)).sort();
const days = files.map((f) => ({ date: f.slice(7, 17), rows: fs.readFileSync(path.join(DIR, f), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) }));

// Average daily volume over the 10 days before `date`, and a market-wide intraday volume curve (share of the day's volume by minute).
const adv = (sym, date) => { const d = daily[sym]?.d ?? []; const i = d.findIndex((k) => k[0] === date); const prev = d.slice(Math.max(0, i - 10), i); return prev.length >= 5 ? prev.reduce((a, k) => a + k[5], 0) / prev.length : null; };
const curve = new Array(400).fill(0); let nCurve = 0;
for (const d of days) for (const r of d.rows) { const tot = r.m.reduce((a, k) => a + k[5], 0); if (!tot) continue; let cum = 0; const f = new Array(400).fill(NaN); for (const k of r.m) { cum += k[5]; f[mm(k[0]) - 555] = cum / tot; } let last = 0; for (let i = 0; i < 376; i++) { if (!isNaN(f[i])) last = f[i]; curve[i] += last; } nCurve++; }
for (let i = 0; i < 376; i++) curve[i] /= nCurve || 1;

function run(cfg) {
  const out = [];
  for (const day of days) {
    // signals per stock, then a time-ordered portfolio with a position cap
    const events = [];
    for (const r of day.rows) {
      const A = adv(r.sym, day.date);
      let hi = 0, lo = Infinity, pv = 0, vv = 0, cum = 0, okL = 0, okS = 0;
      for (let i = 0; i < r.m.length - 1; i++) {
        const [t, o, h, l, c, v] = r.m[i]; const m = mm(t);
        hi = Math.max(hi, h); lo = Math.min(lo, l); pv += ((h + l + c) / 3) * v; vv += v; cum += v;
        const vwap = vv ? pv / vv : c, chg = (c / r.prev - 1) * 100, value = cum * vwap;
        const rvol = A ? cum / (A * Math.max(0.02, curve[m - 555] || 0.02)) : 0;
        if (m < cfg.from || m >= cfg.to || value < 2e7 || (cfg.rvol && rvol < cfg.rvol)) { okL = okS = 0; continue; }
        const back = cfg.chaseMin ? r.m[Math.max(0, i - cfg.chaseMin)][4] : 0; // close N minutes ago
        const chased = cfg.chaseMin && (c / back - 1) * 100 > cfg.chasePct; // jumped more than chasePct% in the last chaseMin minutes
        // Burst ("catch the jump"): the price moved burstPct% in the last burstMin minutes on minute volume >= burstVolX x the day's
        // average minute so far. Replaces the "at the day high" rule when set.
        let burstL = true, burstS = true;
        if (cfg.burstMin) {
          const ref = r.m[Math.max(0, i - cfg.burstMin)][4], mv = r.m.slice(Math.max(0, i - cfg.burstMin + 1), i + 1).reduce((a, k) => a + k[5], 0) / cfg.burstMin;
          const avgMin = cum / (i + 1), mom = (c / ref - 1) * 100, volOk = mv >= (cfg.burstVolX ?? 0) * avgMin;
          burstL = mom >= cfg.burstPct && volOk; burstS = -mom >= cfg.burstPct && volOk;
        }
        const atHi = cfg.burstMin ? true : c >= hi * 0.995, atLo = cfg.burstMin ? true : c <= lo * 1.005;
        const L = !cfg.longsOff && chg >= cfg.minChg && chg <= (cfg.maxChg ?? 18) && atHi && c > vwap && c > o && !chased && burstL;
        const S = cfg.shorts && -chg >= (cfg.shortMin ?? 7) && -chg <= 18 && atLo && c < vwap && c < o && burstS;
        okL = L ? okL + 1 : 0; okS = S ? okS + 1 : 0;
        if (okL >= cfg.confirm) { events.push({ t: m, i: i + 1, r, side: "long", rvol, chg }); okL = 0; }
        if (okS >= cfg.confirm) { events.push({ t: m, i: i + 1, r, side: "short", rvol, chg }); okS = 0; }
      }
    }
    events.sort((a, b) => a.t - b.t || b.rvol - a.rvol);
    const open = []; const count = {}; const lastExit = {};
    for (const e of events) {
      for (let k = open.length - 1; k >= 0; k--) if (open[k].exitT <= e.t) open.splice(k, 1);
      if (open.length >= cfg.maxPos) continue;
      if ((count[e.r.sym] ?? 0) >= (cfg.onePer ? 1 : 2) || (lastExit[e.r.sym] && e.t - lastExit[e.r.sym] < 10)) continue;
      if (open.some((p) => p.sym === e.r.sym)) continue;
      const tr = simulate(e, cfg);
      if (!tr) continue;
      count[e.r.sym] = (count[e.r.sym] ?? 0) + 1; lastExit[e.r.sym] = tr.exitT;
      open.push({ sym: e.r.sym, exitT: tr.exitT });
      out.push({ date: day.date, sym: e.r.sym, ...tr, r: e.r });
    }
  }
  return out;
}

function simulate(e, cfg) {
  SLIP = cfg.noSlip ? 0 : 0.0005;
  const m = e.r.m, L = e.side === "long";
  const bar = m[e.i]; if (!bar) return null;
  const entry = L ? bar[1] * (1 + SLIP) : bar[1] * (1 - SLIP);
  const qty = Math.floor(cfg.alloc / entry); if (qty < 1) return null;
  const t0 = mm(bar[0]); let best = entry, exit = null, reason = "", exitT = 0;
  const upper = e.r.prev * 1.2, lower = e.r.prev * 0.8; // unknown band: 20% assumed for the circuit exit
  for (let j = e.i; j < m.length; j++) {
    const [t, o, h, l, c] = m[j]; const tm = mm(t);
    const tr = cfg.tightAfter && (L ? best / entry - 1 : 1 - best / entry) * 100 >= cfg.tightAfter ? cfg.tightTrail : cfg.trail;
    let stop = L ? Math.max(entry * (1 - cfg.stopPct / 100), best * (1 - tr / 100)) : Math.min(entry * (1 + cfg.stopPct / 100), best * (1 + tr / 100));
    if (cfg.maxLoss) stop = L ? Math.max(stop, entry - cfg.maxLoss / qty) : Math.min(stop, entry + cfg.maxLoss / qty);
    const adverse = L ? l : h;
    if (L ? adverse <= stop : adverse >= stop) { const px = L ? Math.min(o, stop) : Math.max(o, stop); exit = L ? px * (1 - SLIP) : px * (1 + SLIP); reason = "stop/trail/loss"; exitT = tm; break; }
    best = L ? Math.max(best, h) : Math.min(best, l);
    if (L ? h >= upper * 0.995 : l <= lower * 1.005) { exit = L ? upper * 0.995 : lower * 1.005; reason = "circuit"; exitT = tm; break; }
    const gain = (L ? c / entry - 1 : 1 - c / entry) * 100;
    if (cfg.timeStop && tm - t0 >= cfg.timeStop && gain < cfg.timeGain) { exit = L ? c * (1 - SLIP) : c * (1 + SLIP); reason = "time"; exitT = tm; break; }
    if (tm >= 910) { exit = L ? c * (1 - SLIP) : c * (1 + SLIP); reason = "15:10"; exitT = tm; break; }
  }
  if (exit === null) { const c = m[m.length - 1][4]; exit = c; reason = "end"; exitT = 930; }
  const bV = L ? entry * qty : exit * qty, sV = L ? exit * qty : entry * qty;
  const gross = sV - bV, f = fees(bV, sV);
  return { side: e.side, t: t0, entry, exit, qty, gross, net: gross - f, reason, exitT, held: exitT - t0, rvol: e.rvol, chg: e.chg };
}

const base = { from: 9 * 60 + 20, to: 14 * 60, minChg: 4, shorts: true, confirm: 1, maxPos: 6, alloc: 8333, stopPct: 2, trail: 2, tightAfter: 3, tightTrail: 1, maxLoss: 100, timeStop: 15, timeGain: 1, rvol: 0 };
const V = {
  "user Rs100 (Wren, retired)": base,
  "user Rs30": { ...base, maxLoss: 30 },
  "user Rs60": { ...base, maxLoss: 60 },
  "user, no loss limit (2% stop)": { ...base, maxLoss: 0 },
  "user, no time stop": { ...base, timeStop: 0 },
  "user, time stop 30 min": { ...base, timeStop: 30 },
  "user, time stop 15 min needs +0.5%": { ...base, timeGain: 0.5 },
  "user, no tight trail": { ...base, tightAfter: 0 },
  "user, trail 1.5%": { ...base, trail: 1.5 },
  "user, trail 3%": { ...base, trail: 3, tightAfter: 5, tightTrail: 1.5 },
  "user, longs only": { ...base, shorts: false },
  "user, up 5%+": { ...base, minChg: 5 },
  "user, up 6%+": { ...base, minChg: 6 },
  "user, rvol >= 2": { ...base, rvol: 2 },
  "user, rvol >= 3": { ...base, rvol: 3 },
  "user, rvol >= 5": { ...base, rvol: 5 },
  "user, entries to 12:00": { ...base, to: 12 * 60 },
  "user, entries from 09:16": { ...base, from: 9 * 60 + 16 },
  "user, 2-bar confirm": { ...base, confirm: 2 },
  "user, 3 positions x 16.6k": { ...base, maxPos: 3, alloc: 16666 },
  "original momentum (5%, 3 pos, 2% trail, to 12:00)": { ...base, minChg: 5, maxPos: 3, alloc: 16666, maxLoss: 0, timeStop: 0, tightAfter: 0, from: 570, to: 720 },
  // longer holds, fewer trades (the replay says churn + charges are the main cost)
  "hold: 4%, 6 pos, 2% stop+trail, no time stop": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 0 },
  "hold: same, entries to 12:00": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 0, to: 720 },
  "hold: same, to 12:00, trail 3%": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 0, to: 720, trail: 3, stopPct: 3 },
  "hold: same, to 12:00, rvol>=2": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 0, to: 720, rvol: 2 },
  "hold: same, to 12:00, 1 entry/stock": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 0, to: 720, onePer: true },
  "hold: Rs100 limit, no time stop, to 12:00": { ...base, timeStop: 0, tightAfter: 0, to: 720 },
  "hold: time stop 45m/+0.5%, to 12:00": { ...base, maxLoss: 0, timeStop: 45, timeGain: 0.5, tightAfter: 0, to: 720 },
  "hold: 5%+, 6 pos, to 12:00": { ...base, minChg: 5, maxLoss: 0, timeStop: 0, tightAfter: 0, to: 720 },
  "hold: tight 1% after +5%, to 12:00": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 5, tightTrail: 1, to: 720 },
  "hold: longs only, to 12:00": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 0, to: 720, shorts: false },
  "HOLD candidate: 4%, 6 pos, 2% stop/trail, 1% after +5%, to 14:00": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 5, tightTrail: 1 },
  "HOLD candidate, no slippage": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 5, tightTrail: 1, noSlip: true },
  "user Rs100, no slippage": { ...base, noSlip: true },
  // Dec 14 ideas (from that day's Stork log), tested on every replay day, not just Dec 14:
  "H longs only": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 5, tightTrail: 1, shorts: false },
  "H longs, no chase 3%/5m": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 5, tightTrail: 1, shorts: false, chaseMin: 5, chasePct: 3 },
  "H longs, no chase 2%/5m": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 5, tightTrail: 1, shorts: false, chaseMin: 5, chasePct: 2 },
  "H longs, from 09:45": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 5, tightTrail: 1, shorts: false, from: 585 },
  "H longs, from 10:00": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 5, tightTrail: 1, shorts: false, from: 600 },
  "H longs, 1 entry/stock": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 5, tightTrail: 1, shorts: false, onePer: true },
  "H longs, up 4-10% only": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 5, tightTrail: 1, shorts: false, maxChg: 10 },
  "H longs, 3% first stop": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 5, tightTrail: 1, shorts: false, stopPct: 3 },
  "H longs, 2-bar confirm": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 5, tightTrail: 1, shorts: false, confirm: 2 },
  "H longs, rvol>=3": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 5, tightTrail: 1, shorts: false, rvol: 3 },
  "H longs, no chase 3%/5m, from 09:45": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 5, tightTrail: 1, shorts: false, chaseMin: 5, chasePct: 3, from: 585 },
  "H longs, no chase 3%/5m, 1 entry/stock": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 5, tightTrail: 1, shorts: false, chaseMin: 5, chasePct: 3, onePer: true },
  "hold: shorts only, to 12:00": { ...base, maxLoss: 0, timeStop: 0, tightAfter: 0, to: 720, longsOff: true },
  // YW = Heron as live on Dec 29 (5%+, 5 positions, 2% stop/trail, 1% once +3%) without the order-book check; variations test the cutoff and the entry threshold
  "YW today (09:20-14:30)": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 870 },
  "YW cutoff 13:30": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 810 },
  "YW cutoff 15:00": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 900 },
  "YW entries only 14:30-15:00": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, from: 870, to: 900 },
  "YW from 09:45": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 870, from: 585 },
  "YW up 3%+": { ...base, minChg: 3, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 870 },
  "YW up 4%+": { ...base, minChg: 4, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 870 },
  "YW up 7%+": { ...base, minChg: 7, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 870 },
  "YW 10 positions": { ...base, minChg: 5, maxPos: 10, alloc: 5000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 870 },
  "YW 1 entry/stock": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 870, onePer: true },
  "YW longs only": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 870, shorts: false },
  "YW shorts only": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 870, longsOff: true },
  "YW stops: 2% / tight 1% after +3% (today)": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, to: 870, stopPct: 2, trail: 2, tightAfter: 3, tightTrail: 1 },
  "YW stops: 2% / no tightening": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, to: 870, stopPct: 2, trail: 2, tightAfter: 0 },
  "YW stops: 2% / tight 1.5% after +5%": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, to: 870, stopPct: 2, trail: 2, tightAfter: 5, tightTrail: 1.5 },
  "YW stops: 3% / no tightening": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, to: 870, stopPct: 3, trail: 3, tightAfter: 0 },
  "YW stops: 3% / tight 2% after +6%": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, to: 870, stopPct: 3, trail: 3, tightAfter: 6, tightTrail: 2 },
  "YW stops: 4% / no tightening": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, to: 870, stopPct: 4, trail: 4, tightAfter: 0 },
  "YW stops: 1.5% / tight 1% after +3%": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, to: 870, stopPct: 1.5, trail: 1.5, tightAfter: 3, tightTrail: 1 },
  "YW stops: 2% first, 3% trail, no tightening": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, to: 870, stopPct: 2, trail: 3, tightAfter: 0 },
  "YW rvol>=3": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 870, rvol: 3 },
  "YW rvol>=5": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 870, rvol: 5 },
  "YW 3 positions": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 870, maxPos: 3, alloc: 16666 },
  "YW 2 positions": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 870, maxPos: 2, alloc: 25000 },
  "YW 1/stock + rvol>=3": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 870, onePer: true, rvol: 3 },
  "YW 1/stock + from 09:45": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 870, onePer: true, from: 585 },
  "YW 1/stock + rvol>=3 + from 09:45": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 870, onePer: true, rvol: 3, from: 585 },
  "YW 1/stock + up 3%+": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 870, onePer: true, minChg: 3 },
  "YW 1/stock + up 3%+ + rvol>=3": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 870, onePer: true, minChg: 3, rvol: 3 },
  "YW 1/stock + 3 positions": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 870, onePer: true, maxPos: 3, alloc: 16666 },
  "YW 1/stock + shorts only": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 870, onePer: true, longsOff: true },
  "YW 1/stock + no chase 3%/5m": { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, tightAfter: 3, tightTrail: 1, to: 870, onePer: true, chaseMin: 5, chasePct: 3 },
};
// Day-level rules on top of a variant: every minute, day P&L = closed trades + open trades marked at that minute's close (after
// charges). lock: once the day reached `lockAt`, close everything and stop for the day if it falls back to `keep` x the peak.
// loss: close everything and stop at -loss. target: close everything and stop at +target.
function dayRule(trades, rule) {
  const out = [];
  for (const date of [...new Set(trades.map((t) => t.date))]) {
    const T = trades.filter((t) => t.date === date);
    const bars = T.map((t) => new Map(t.r.m.map((k) => [mm(k[0]), k])));
    let peak = 0, stopAt = null;
    for (let m = 555; m <= 930 && stopAt === null; m++) {
      let eq = 0;
      T.forEach((t, i) => {
        if (t.t >= m) return; // entered at the open of minute t: marked from the next minute
        if (t.exitT <= m) { eq += t.net; return; }
        let k = null; for (let x = m; x >= t.t && !k; x--) k = bars[i].get(x) ?? null;
        const px = k ? k[4] : t.entry, L = t.side === "long";
        const g = (L ? px - t.entry : t.entry - px) * t.qty;
        eq += g - fees(L ? t.entry * t.qty : px * t.qty, L ? px * t.qty : t.entry * t.qty);
      });
      peak = Math.max(peak, eq);
      if ((rule.loss && eq <= -rule.loss) || (rule.target && eq >= rule.target) || (rule.lockAt && peak >= rule.lockAt && eq <= peak * rule.keep)) stopAt = m;
    }
    T.forEach((t, i) => {
      if (stopAt === null || t.exitT <= stopAt) return out.push(t);
      if (t.t >= stopAt) return; // never entered: the day was stopped
      let k = null; for (let x = stopAt; x >= t.t && !k; x--) k = bars[i].get(x) ?? null;
      const L = t.side === "long", px = (k ? k[4] : t.entry) * (L ? 1 - SLIP : 1 + SLIP);
      const bV = L ? t.entry * t.qty : px * t.qty, sV = L ? px * t.qty : t.entry * t.qty;
      out.push({ ...t, exit: px, exitT: stopAt, reason: "day rule", gross: sV - bV, net: sV - bV - fees(bV, sV) });
    });
  }
  return out;
}

const only = process.argv[3];
console.log(`days: ${days.map((d) => d.date).join(" ")} · movers/day: ${days.map((d) => d.rows.length).join(" ")}`);
console.log("variant".padEnd(52), "trades  win%  avgNet   net   gross  fees  | per-day net");
for (const [name, cfg] of Object.entries(V)) {
  if (only && !name.includes(only)) continue;
  const tr = run(cfg);
  const net = tr.reduce((a, t) => a + t.net, 0), gross = tr.reduce((a, t) => a + t.gross, 0);
  const wins = tr.filter((t) => t.net > 0).length;
  const per = days.map((d) => Math.round(tr.filter((t) => t.date === d.date).reduce((a, t) => a + t.net, 0)));
  console.log(name.padEnd(52), String(tr.length).padStart(6), (tr.length ? (100 * wins / tr.length).toFixed(0) : "0").padStart(5), (tr.length ? net / tr.length : 0).toFixed(1).padStart(7), net.toFixed(0).padStart(6), gross.toFixed(0).padStart(7), (gross - net).toFixed(0).padStart(5), " |", per.join(" "));
  if (process.env.DETAIL === name) for (const t of tr) console.log(" ", t.date, t.sym.padEnd(12), t.side, String(t.t), t.entry.toFixed(2), t.exit.toFixed(2), t.net.toFixed(0), t.reason, t.held + "m", "rvol", t.rvol.toFixed(1));
}

if (process.env.DAYRULES) {
  const H = { ...base, maxLoss: 0, timeStop: 0, tightAfter: 5, tightTrail: 1, shorts: false };
  const variants = { "Hold longs (live now)": H, "Hold longs, 1/stock": { ...H, onePer: true }, "Hold longs, from 10:00": { ...H, from: 600 } };
  const rules = {
    "none": {},
    "lock 300, keep 50%": { lockAt: 300, keep: 0.5 }, "lock 500, keep 50%": { lockAt: 500, keep: 0.5 }, "lock 500, keep 70%": { lockAt: 500, keep: 0.7 },
    "lock 800, keep 60%": { lockAt: 800, keep: 0.6 }, "lock 1000, keep 70%": { lockAt: 1000, keep: 0.7 },
    "target 500": { target: 500 }, "target 1000": { target: 1000 },
    "loss 500": { loss: 500 }, "loss 800": { loss: 800 },
    "lock 500/50% + loss 500": { lockAt: 500, keep: 0.5, loss: 500 }, "lock 500/50% + loss 800": { lockAt: 500, keep: 0.5, loss: 800 },
    "lock 300/50% + loss 500": { lockAt: 300, keep: 0.5, loss: 500 },
  };
  console.log("\nDAY RULES".padEnd(53), "trades  net    green days | per-day net");
  for (const [vn, cfg] of Object.entries(variants)) {
    const base0 = run(cfg);
    for (const [rn, rule] of Object.entries(rules)) {
      const tr = dayRule(base0, rule);
      const per = days.map((d) => Math.round(tr.filter((t) => t.date === d.date).reduce((a, t) => a + t.net, 0)));
      const net = per.reduce((a, b) => a + b, 0);
      console.log(`${vn} · ${rn}`.padEnd(52), String(tr.length).padStart(6), String(net).padStart(6), String(per.filter((x) => x > 0).length).padStart(4) + "/" + per.length, " |", per.join(" "));
    }
  }
}

if (process.env.BURST) {
  const H = { ...base, maxLoss: 0, timeStop: 0, tightAfter: 5, tightTrail: 1, shorts: false };
  const show = (name, cfg) => {
    const tr = run(cfg);
    const per = days.map((d) => Math.round(tr.filter((t) => t.date === d.date).reduce((a, t) => a + t.net, 0)));
    const net = per.reduce((a, b) => a + b, 0), gross = tr.reduce((a, t) => a + t.gross, 0), w = tr.filter((t) => t.net > 0).length;
    console.log(name.padEnd(46), String(tr.length).padStart(5), String(Math.round(100 * w / (tr.length || 1))).padStart(4), String(net).padStart(7), String(Math.round(gross)).padStart(7), String(per.filter((x) => x > 0).length).padStart(3) + "/" + per.length, "|", per.join(" "));
  };
  console.log("\nBURST".padEnd(47), "trades win%   net   gross green | per-day");
  show("Hold longs (live now)", H);
  for (const W of [1, 3, 5]) for (const X of [1.5, 2, 3]) for (const K of [3, 5]) for (const T of [2, 3])
    show(`burst ${X}%/${W}m vol${K}x trail${T}`, { ...H, burstMin: W, burstPct: X, burstVolX: K, trail: T, stopPct: T, tightAfter: T === 3 ? 6 : 5 });
  for (const W of [3, 5]) for (const X of [2, 3]) show(`burst ${X}%/${W}m vol3x trail2 +shorts`, { ...H, burstMin: W, burstPct: X, burstVolX: 3, shorts: true });
  for (const X of [2.5, 3, 4]) for (const T of [2, 3]) {
    show(`1m burst ${X}% vol3x trail${T} longs`, { ...H, burstMin: 1, burstPct: X, burstVolX: 3, trail: T, stopPct: T });
    show(`1m burst ${X}% vol3x trail${T} longs+shorts`, { ...H, burstMin: 1, burstPct: X, burstVolX: 3, trail: T, stopPct: T, shorts: true });
    show(`1m burst ${X}% vol3x trail${T} shorts only`, { ...H, burstMin: 1, burstPct: X, burstVolX: 3, trail: T, stopPct: T, shorts: true, longsOff: true });
  }
  show("1m burst 3% vol3x trail2, entries 09:16-15:00", { ...H, burstMin: 1, burstPct: 3, burstVolX: 3, from: 556, to: 900 });
  show("1m burst 3% vol3x trail2, any gain >= 2%", { ...H, burstMin: 1, burstPct: 3, burstVolX: 3, minChg: 2 });
}

if (process.env.DAYYW) {
  // Profit protection on Heron: once the day's P&L (closed + open, after charges) has reached lockAt, close everything and stop for the day if it falls back to keep x the peak.
  const Y = { ...base, minChg: 5, maxPos: 5, alloc: 10000, maxLoss: 0, timeStop: 0, to: 870 };
  const variants = { "no-book, 1% tight trail (today)": { ...Y, stopPct: 2, trail: 2, tightAfter: 3, tightTrail: 1 }, "wide trail 3%": { ...Y, stopPct: 2, trail: 3, tightAfter: 0 } };
  const rules = { "none": {}, "lock 150 keep 50%": { lockAt: 150, keep: 0.5 }, "lock 300 keep 50%": { lockAt: 300, keep: 0.5 }, "lock 300 keep 70%": { lockAt: 300, keep: 0.7 }, "lock 500 keep 50%": { lockAt: 500, keep: 0.5 }, "lock 500 keep 70%": { lockAt: 500, keep: 0.7 },
    "lock 800 keep 60%": { lockAt: 800, keep: 0.6 }, "target 300": { target: 300 }, "target 500": { target: 500 }, "target 1000": { target: 1000 }, "loss 500": { loss: 500 }, "loss 300": { loss: 300 }, "lock 300/50% + loss 500": { lockAt: 300, keep: 0.5, loss: 500 } };
  console.log("\nDAYYW".padEnd(60), "trades   net  green | per-day");
  for (const [vn, cfg] of Object.entries(variants)) {
    const base0 = run(cfg);
    for (const [rn, rule] of Object.entries(rules)) {
      const tr = dayRule(base0, rule);
      const per = days.map((d) => Math.round(tr.filter((t) => t.date === d.date).reduce((a, t) => a + t.net, 0)));
      const net = per.reduce((a, b) => a + b, 0);
      console.log(`${vn} · ${rn}`.padEnd(59), String(tr.length).padStart(5), String(net).padStart(7), String(per.filter((x) => x > 0).length).padStart(3) + "/" + per.length, " | last6", per.slice(-6).reduce((a, b) => a + b, 0), " best day", Math.max(...per), " worst day", Math.min(...per));
    }
  }
}
