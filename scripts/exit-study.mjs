// Read-only diagnosis of ONE bot on ONE day: same entries, but replay the day's 1-minute prices with different exit rules.
//   docker compose exec app node scripts/exit-study.mjs [bot=heron] [date=today IST]
// Needs today's Zerodha login (token.json). Only reads candles from Kite; places nothing.
// Minute resolution, pessimistic: a stop is checked against the minute's low (high for shorts) BEFORE the best price is updated.
import fs from "node:fs";
import path from "node:path";

const DATA = process.env.DATA_DIR ?? "data";
const BOT = process.argv[2] ?? "heron";
const DATE = process.argv[3] ?? new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const tok = JSON.parse(fs.readFileSync(path.join(DATA, "token.json"), "utf8"));
const H = { "X-Kite-Version": "3", Authorization: `token ${process.env.KITE_API_KEY}:${tok.access_token ?? tok.accessToken ?? tok.token}` };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fees = (b, s) => { const br = Math.min(20, b * 0.0003) + Math.min(20, s * 0.0003), ex = (b + s) * 0.0000307; return br + s * 0.00025 + ex + (b + s) * 1e-6 + b * 0.00003 + 0.18 * (br + ex); };
const SLIP = 0.0005;

const trades = JSON.parse(fs.readFileSync(path.join(DATA, "shadow", BOT, `trader-${DATE}.json`), "utf8")).trades;
const csv = await (await fetch("https://api.kite.trade/instruments/NSE", { headers: H })).text();
const tokenOf = {};
for (const l of csv.split("\n")) { const c = l.split(","); if (c[11] === "EQ" || c[9] === "EQ") tokenOf[c[2]] = c[0]; }

const candles = {};
for (const s of [...new Set(trades.map((t) => t.symbol))]) {
  const tk = tokenOf[s]; if (!tk) { console.log("no token for", s); continue; }
  const r = await fetch(`https://api.kite.trade/instruments/historical/${tk}/minute?from=${DATE}+09:15:00&to=${DATE}+15:30:00`, { headers: H });
  const j = await r.json();
  candles[s] = (j.data?.candles ?? []).map((k) => ({ m: +k[0].slice(11, 13) * 60 + +k[0].slice(14, 16), o: k[1], h: k[2], l: k[3], c: k[4] }));
  await sleep(400);
}
const istMin = (iso) => { const d = new Date(new Date(iso).getTime() + 5.5 * 3600e3); return d.getUTCHours() * 60 + d.getUTCMinutes(); };

// rule = { stop: first stop %, trail: trail % off the best price (0 = none), tightAfter, tight } ; square-off 15:10
function sim(t, rule) {
  const L = t.side !== "short", cs = (candles[t.symbol] ?? []).filter((c) => c.m > istMin(t.entryT) && c.m <= 15 * 60 + 9);
  if (!cs.length) return null;
  let best = t.entry, exit = null, why = "";
  for (const c of cs) {
    const gain = ((L ? best - t.entry : t.entry - best) / t.entry) * 100;
    const tr = rule.trail ? (rule.tightAfter && gain >= rule.tightAfter ? Math.min(rule.trail, rule.tight) : rule.trail) : 0;
    let stop = L ? t.entry * (1 - rule.stop / 100) : t.entry * (1 + rule.stop / 100);
    if (tr) stop = L ? Math.max(stop, best * (1 - tr / 100)) : Math.min(stop, best * (1 + tr / 100));
    if (rule.target) { const tg = L ? t.entry * (1 + rule.target / 100) : t.entry * (1 - rule.target / 100); if (L ? c.h >= tg : c.l <= tg) { exit = tg; why = "target"; break; } }
    if (L ? c.l <= stop : c.h >= stop) { exit = L ? Math.min(c.o, stop) : Math.max(c.o, stop); why = "stop"; break; }
    best = L ? Math.max(best, c.h) : Math.min(best, c.l);
  }
  if (exit === null) { exit = cs[cs.length - 1].c; why = "15:10"; }
  exit = L ? exit * (1 - SLIP) : exit * (1 + SLIP);
  const b = L ? t.qty * t.entry : t.qty * exit, s = L ? t.qty * exit : t.qty * t.entry;
  return { net: (s - b) - fees(b, s), why };
}
// What the stock did after our entry, with no rule at all
function excursion(t) {
  const L = t.side !== "short", cs = (candles[t.symbol] ?? []).filter((c) => c.m > istMin(t.entryT) && c.m <= 15 * 60 + 9);
  if (!cs.length) return null;
  const f = (p) => ((L ? p - t.entry : t.entry - p) / t.entry) * 100;
  let mfe = -1e9, mae = 1e9, mfeAt = 0, maeBefore = 0;
  for (const c of cs) { const up = f(L ? c.h : c.l), dn = f(L ? c.l : c.h); if (up > mfe) { mfe = up; mfeAt = c.m; maeBefore = mae; } mae = Math.min(mae, dn); }
  return { mfe, mae, maeBeforePeak: maeBefore, hold: f(cs[cs.length - 1].c), peakMin: mfeAt - istMin(t.entryT) };
}

const RULES = {
  "today's rule (2% stop/trail, 1% once +3%)": { stop: 2, trail: 2, tightAfter: 3, tight: 1 },
  "wider trail 3%": { stop: 2, trail: 3 },
  "wider trail 4%": { stop: 2, trail: 4 },
  "2% stop, no trail, hold to 15:10": { stop: 2, trail: 0 },
  "3% stop, no trail, hold to 15:10": { stop: 3, trail: 0 },
  "tighter: 1% stop & trail": { stop: 1, trail: 1 },
  "2% stop + 2% target": { stop: 2, trail: 0, target: 2 },
  "2% stop + 4% target": { stop: 2, trail: 0, target: 4 },
};
console.log(`\n${BOT} ${DATE}: ${trades.length} trades, actual net ₹${Math.round(trades.reduce((a, t) => a + t.pnl, 0))}\n`);
const rows = Object.entries(RULES).map(([name, r]) => { const out = trades.map((t) => sim(t, r)); const ok = out.filter(Boolean); return { rule: name, net: Math.round(ok.reduce((a, x) => a + x.net, 0)), wins: ok.filter((x) => x.net > 0).length, n: ok.length }; });
console.table(rows);
const ps = trades.map(excursion).filter(Boolean), avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
console.log(`Same ${ps.length} entries, no exit rule at all:`);
console.log(`  best the price ever gave us after entry (avg): +${avg(ps.map((p) => p.mfe)).toFixed(2)}%   worst dip (avg): ${avg(ps.map((p) => p.mae)).toFixed(2)}%`);
console.log(`  if simply held to 15:10 (avg): ${avg(ps.map((p) => p.hold)).toFixed(2)}%   trades finishing in profit: ${ps.filter((p) => p.hold > 0).length}/${ps.length}`);
console.log(`  went up at least 2% at some point: ${ps.filter((p) => p.mfe >= 2).length}/${ps.length}   at least 4%: ${ps.filter((p) => p.mfe >= 4).length}/${ps.length}`);
console.log(`  dipped 1%+ before its peak (late entry): ${ps.filter((p) => p.maeBeforePeak <= -1).length}/${ps.length}`);
console.log("\nper trade: symbol side | our result | peak % (after min) | worst dip % | held-to-15:10 %");
trades.forEach((t) => { const p = excursion(t); if (p) console.log(`${t.symbol.padEnd(11)} ${(t.side ?? "long").padEnd(5)} | ₹${String(Math.round(t.pnl)).padStart(5)} | peak +${p.mfe.toFixed(1)}% (${p.peakMin}m) | dip ${p.mae.toFixed(1)}% | 15:10 ${p.hold.toFixed(1)}%`); });
