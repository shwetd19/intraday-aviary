/**
 * Backtest of the breakout rules (docs/FALCON_RULES.md, stage 1) on Kite 5-minute history, using the SAME rule functions as the bot.
 *
 *   node --import ./tests/register.mjs scripts/backtest.ts [--days 365] [--to 2026-11-30] [--symbols DHANBANK,IDEA] [--capital 3000] [--risk 0.5]
 *
 * Needs KITE_API_KEY and a valid login token (data/token.json, i.e. log in on the site that day). History is cached in
 * data/hist/, so re-runs are fast. Output: data/backtest/trades-<run>.csv and a summary.
 *
 * How the simulation differs from the live bot (read before trusting the result):
 *  - The stock list uses TODAY's listed stocks and circuit bands (stocks that were delisted or changed band are missed).
 *  - Candles only (rulebook 9.1): no BUY/SELL volume and no big trades, so rules 3.6, 4.6 and the opposite-pressure exit 6.6
 *    are skipped. VWAP is rebuilt from 5-minute candles (typical price x volume). Circuit limits = previous close +/- today's band.
 *  - Rule 4.9 (stock allowed for intraday shorting) is not known historically: all shorts are assumed allowed.
 *  - Entry: the LIMIT (close + 0.1%) fills if the NEXT candle trades at or below it (at its open if that is lower);
 *    the bot gives it 2 minutes, the backtest the whole next candle.
 *  - Inside a candle we cannot see the order of prices: if a candle touches the stop, the stop is assumed to come first.
 *  - The daily loss limit uses closed (realised) trades, as in the rulebook (7.3).
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import * as kite from "../lib/kite";
import { loadToken, dataDir } from "../lib/tokenStore";
import { ODD_SERIES } from "../lib/strategy";
import { fees } from "../lib/fees";
import { bcfg, bandOf, entryCheck, planTrade, exitCheck, dayStop, r2, type Candle, type BCfg, type Side } from "../lib/breakout/rules";

type Row = (string | number)[];
const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const istDate = (ms: number) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);
const LEVERAGE = 5; // total position value cap = capital x 5 (Zerodha MIS on most liquid stocks)

async function history(token: string, inst: number, from: string, to: string): Promise<Row[]> {
  const dir = path.join(dataDir(), "hist"); mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${inst}.json`);
  if (existsSync(f)) { const c = JSON.parse(readFileSync(f, "utf8")); if (c.from <= from && c.to >= to) return c.rows; }
  const rows: Row[] = [];
  for (let a = Date.parse(from); a <= Date.parse(to); a += 100 * 86400_000) {
    const b = Math.min(a + 99 * 86400_000, Date.parse(to));
    rows.push(...await kite.historical(token, inst, "5minute", `${istDate(a)} 09:00:00`, `${istDate(b)} 23:59:59`));
    await sleep(350); // Kite: ~3 historical calls per second
  }
  writeFileSync(f, JSON.stringify({ from, to, rows }));
  return rows;
}

type Cand = {
  symbol: string; side: Side; date: string; tSignal: number; tEntry: number; tExit: number;
  entry: number; qty: number; R: number; exitValue: number; gross: number; fees: number; net: number; rMult: number; exitReason: string; volX: number;
};

/** All trades the rules would make in one stock, ignoring the account-wide limits (applied later). */
function simulateStock(symbol: string, rows: Row[], band: number, tick: number, cfg: BCfg, fromDate: string): Cand[] {
  const days = new Map<string, Candle[]>();
  for (const r of rows) {
    const s = String(r[0]); const d = s.slice(0, 10);
    // Candles only: no BUY/SELL volume and no big trades, so rules 3.6/4.6 and 6.6 are skipped (rulebook 9.1).
    (days.get(d) ?? days.set(d, []).get(d)!).push({ t: Date.parse(s.slice(0, 19) + "+05:30"), slot: s.slice(11, 16), o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5] });
  }
  const dates = [...days.keys()].sort();
  const out: Cand[] = [];
  for (let di = cfg.baselineDays; di < dates.length; di++) {
    const date = dates[di]; if (date < fromDate) continue;
    const window = dates.slice(di - cfg.baselineDays, di);
    // Baseline from the previous 20 trading days (1.2-1.3).
    const slots: Record<string, number> = {}; let value = 0;
    for (const w of window) for (const c of days.get(w)!) { slots[c.slot] = (slots[c.slot] ?? 0) + c.v; value += c.c * c.v; }
    if (value / window.length < cfg.minAvgValue) continue;
    for (const k of Object.keys(slots)) slots[k] /= window.length;
    const yday = days.get(dates[di - 1])!;
    const prevClose = yday[yday.length - 1].c;
    if (prevClose < cfg.minPrice || prevClose > cfg.maxPrice) continue;
    const upper = prevClose * (1 + band / 100), lower = prevClose * (1 - band / 100);
    const cs = days.get(date)!;
    let pv = 0, vol = 0, dayHigh = 0, dayLow = Infinity;
    for (let i = 0; i < cs.length; i++) {
      const c = cs[i];
      pv += ((c.h + c.l + c.c) / 3) * c.v; vol += c.v;
      const vwap = vol ? pv / vol : c.c;
      const closeMin = Number(c.slot.slice(0, 2)) * 60 + Number(c.slot.slice(3)) + 5;
      const side: Side = cfg.shorts && c.c < c.o ? "short" : "long";
      const ec = entryCheck({ candle: c, closeMinutes: closeMin, dayHighBefore: dayHigh, dayLowBefore: Number.isFinite(dayLow) ? dayLow : 0, vwap, prevClose, upperCircuit: upper, lowerCircuit: lower, normalVol: slots[c.slot], account: { tradedToday: false, open: 0, dayStopped: null } }, side, cfg);
      dayHigh = Math.max(dayHigh, c.h); dayLow = Math.min(dayLow, c.l);
      if (!ec.ok || i + 1 >= cs.length) continue;
      const L = side === "long", sg = L ? 1 : -1;
      const plan = planTrade(c.c, c, tick, side, cfg);
      if (!plan.ok) continue;
      const nx = cs[i + 1];
      if (L ? nx.l > plan.limit : nx.h < plan.limit) continue; // not filled
      const entry = L ? Math.min(nx.o, plan.limit) : Math.max(nx.o, plan.limit);
      const R = r2(Math.abs(entry - plan.stop));
      if (L ? plan.stop >= entry : plan.stop <= entry) continue;
      // Exits (6), from the fill candle on. Inside a candle the stop is assumed to come first.
      let qty = plan.qty, stop = plan.stop, best = entry, hit1R = false, halfDone = false, exitValue = 0, done = 0, reason = "", tExit = 0;
      const close = (n: number, px: number, why: string, t: number) => { exitValue += n * px; done += n; qty -= n; if (qty === 0) { reason = why; tExit = t; } };
      for (let j = i + 1; j < cs.length && qty > 0; j++) {
        const k = cs[j];
        if (L ? k.l <= stop : k.h >= stop) { close(qty, L ? Math.min(k.o, stop) : Math.max(k.o, stop), hit1R ? "stop at entry" : "stop-loss", k.t); break; }
        if (j > i + 1 || (L ? nx.o <= plan.limit : nx.o >= plan.limit)) best = L ? Math.max(best, k.h) : Math.min(best, k.l);
        const kClose = Number(k.slot.slice(0, 2)) * 60 + Number(k.slot.slice(3)) + 5;
        for (const a of exitCheck({ side, entry, R, best, hit1R, halfDone }, k, cs.slice(0, j), vwapAt(cs, j), cfg)) {
          if (a.kind === "stopToEntry") { hit1R = true; stop = entry; if (L ? k.c <= stop : k.c >= stop) { close(qty, k.c, "stop at entry", k.t + 300_000); break; } }
          else if (a.kind === "sellHalf") { halfDone = true; const h = Math.floor(qty / 2); if (h >= 1) close(h, k.c, "2R half", k.t + 300_000); }
          else { close(qty, k.c, a.reason.replace(/ \(.*/, ""), k.t + 300_000); break; }
        }
        if (qty > 0 && kClose >= cfg.timeExit) close(qty, k.c, "square-off 15:10", k.t + 300_000);
      }
      if (qty > 0) { const last = cs[cs.length - 1]; close(qty, last.c, "end of data", last.t + 300_000); }
      const entryVal = entry * done, gross = sg * (exitValue - entryVal), fee = L ? fees(entryVal, exitValue) : fees(exitValue, entryVal);
      out.push({ symbol, side, date, tSignal: c.t + 300_000, tEntry: nx.t, tExit, entry, qty: done, R, exitValue: r2(exitValue), gross: r2(gross), fees: r2(fee), net: r2(gross - fee), rMult: r2(gross / (R * done)), exitReason: reason, volX: ec.volX });
    }
  }
  return out;
}
function vwapAt(cs: Candle[], j: number) { let pv = 0, v = 0; for (let i = 0; i <= j; i++) { pv += ((cs[i].h + cs[i].l + cs[i].c) / 3) * cs[i].v; v += cs[i].v; } return v ? pv / v : cs[j].c; }

/** Account-wide rules in time order: max 3 open, one trade per stock per day, total value cap, daily loss / losers stop. */
function portfolio(all: Cand[], cfg: BCfg) {
  all.sort((a, b) => a.tSignal - b.tSignal || b.volX - a.volX);
  const taken: Cand[] = []; const skipped: Record<string, number> = {};
  let open: Cand[] = [], day = "", realized = 0, losers = 0; let traded = new Set<string>();
  for (const c of all) {
    if (c.date !== day) { day = c.date; open = []; realized = 0; losers = 0; traded = new Set(); }
    for (const o of open.filter((x) => x.tExit <= c.tSignal)) { realized += o.net; if (o.gross < 0) losers++; }
    open = open.filter((x) => x.tExit > c.tSignal);
    const why = traded.has(c.symbol) ? "already traded this stock today" : open.length >= cfg.maxPositions ? "3 positions open" : dayStop(realized, losers, cfg) ? "daily limit" : open.reduce((a, o) => a + o.entry * o.qty, 0) + c.entry * c.qty > cfg.capital * LEVERAGE ? "no margin left" : "";
    if (why) { skipped[why] = (skipped[why] ?? 0) + 1; continue; }
    traded.add(c.symbol); open.push(c); taken.push(c);
  }
  return { taken, skipped };
}

function report(t: Cand[], cfg: BCfg, skipped: Record<string, number>, signals: number) {
  const wins = t.filter((x) => x.net > 0), losses = t.filter((x) => x.net <= 0);
  const sum = (a: Cand[], k: keyof Cand) => r2(a.reduce((s, x) => s + (x[k] as number), 0));
  const avgW = wins.length ? sum(wins, "net") / wins.length : 0, avgL = losses.length ? -sum(losses, "net") / losses.length : 0;
  let eq = 0, peak = 0, dd = 0; for (const x of t) { eq += x.net; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); }
  const byMonth = new Map<string, number>(); for (const x of t) byMonth.set(x.date.slice(0, 7), r2((byMonth.get(x.date.slice(0, 7)) ?? 0) + x.net));
  const reasons = new Map<string, number>(); for (const x of t) reasons.set(x.exitReason, (reasons.get(x.exitReason) ?? 0) + 1);
  const days = new Set(t.map((x) => x.date)).size;
  console.log(`\n==== Breakout backtest: capital Rs ${cfg.capital}, risk ${cfg.riskPct}%/trade (Rs ${r2((cfg.capital * cfg.riskPct) / 100)}) ====`);
  console.log(`signals (all rules met, filled): ${signals}; taken after account limits: ${t.length} on ${days} days; skipped: ${JSON.stringify(skipped)}`);
  console.log(`wins ${wins.length} (${t.length ? r2((wins.length / t.length) * 100) : 0}%), avg win Rs ${r2(avgW)}, avg loss Rs ${r2(avgL)}, ratio ${avgL ? r2(avgW / avgL) : "-"} (plan wants >= 2)`);
  console.log(`gross Rs ${sum(t, "gross")}, charges Rs ${sum(t, "fees")}, NET Rs ${sum(t, "net")} (${r2((sum(t, "net") / cfg.capital) * 100)}% of capital); avg ${t.length ? r2(sum(t, "rMult") / t.length) : 0}R gross/trade; max drawdown Rs ${r2(dd)}`);
  for (const sd of ["long", "short"] as const) { const x = t.filter((y) => y.side === sd); if (x.length) console.log(`${sd}: ${x.length} trades, ${x.filter((y) => y.net > 0).length} wins, net Rs ${sum(x, "net")}`); }
  console.log(`exits: ${[...reasons].map(([k, v]) => `${k} ${v}`).join(", ")}`);
  console.log(`by month: ${[...byMonth].map(([k, v]) => `${k} ${v >= 0 ? "+" : ""}${v}`).join(" | ")}`);
  const pass = avgL > 0 && avgW >= 2 * avgL && sum(t, "net") > 0 && t.length >= 100;
  console.log(`plan's bar (100+ trades, avg win >= 2x avg loss, positive after charges): ${pass ? "MET" : "NOT met"}`);
}

async function main() {
  const token = loadToken();
  if (!token) throw new Error("No valid Zerodha token: log in on the site first (data/token.json).");
  const cfg = { ...bcfg(), capital: Number(arg("capital", String(bcfg().capital))), riskPct: Number(arg("risk", String(bcfg().riskPct))) };
  const to = arg("to", istDate(Date.now() - 86400_000))!;
  const days = Number(arg("days", "365"));
  const fromDate = istDate(Date.parse(to) - days * 86400_000);
  const histFrom = istDate(Date.parse(fromDate) - 45 * 86400_000); // + room for the first 20-day baseline
  const only = arg("symbols")?.split(",").map((s) => s.trim().toUpperCase());
  const inst = (await kite.nseEquities(token)).filter((i) => !ODD_SERIES.test(i.symbol) && (!only || only.includes(i.symbol)));
  const q = await kite.quotes(token, inst.map((i) => i.symbol));
  const list = inst.map((i) => ({ ...i, q: q[`NSE:${i.symbol}`] })).filter((i) => {
    const px = i.q?.last_price; const band = bandOf(i.q?.upper_circuit_limit, i.q?.ohlc?.close);
    return px && px >= cfg.minPrice && px <= cfg.maxPrice && band !== null && cfg.bands.includes(band);
  });
  console.log(`${list.length} stocks to test (${fromDate} to ${to}); history is cached in ${path.join(dataDir(), "hist")}`);
  const all: Cand[] = [];
  for (let n = 0; n < list.length; n++) {
    const s = list[n];
    try {
      const rows = await history(token, s.token, histFrom, to);
      all.push(...simulateStock(s.symbol, rows, bandOf(s.q.upper_circuit_limit, s.q.ohlc.close)!, s.tickSize || 0.05, cfg, fromDate));
    } catch (e) { console.error(`${s.symbol}: ${(e as Error).message}`); }
    if (n % 50 === 49) console.log(`  ${n + 1}/${list.length} stocks, ${all.length} raw signals so far`);
  }
  const { taken, skipped } = portfolio(all, cfg);
  const outDir = path.join(dataDir(), "backtest"); mkdirSync(outDir, { recursive: true });
  const f = path.join(outDir, `trades-${fromDate}-${to}.csv`);
  writeFileSync(f, ["date,symbol,side,entry_time,exit_time,entry,qty,R,exit_value,gross,fees,net,r_mult,exit_reason,vol_x",
    ...taken.map((x) => [x.date, x.symbol, x.side, new Date(x.tEntry).toISOString(), new Date(x.tExit).toISOString(), x.entry, x.qty, x.R, x.exitValue, x.gross, x.fees, x.net, x.rMult, x.exitReason, x.volX].join(","))].join("\n"));
  report(taken, cfg, skipped, all.length);
  console.log(`trades: ${f}`);
}

const isMain = process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]));
if (isMain) main().catch((e) => { console.error(e.message); process.exit(1); });

export { simulateStock, portfolio };
