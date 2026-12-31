import { readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import path from "node:path";
import { ODD_SERIES, isFund } from "../strategy";
import { type BCfg, bandOf, r2 } from "./rules";

/** Kite candle row: [timestamp "2026-11-12T09:15:00+0530", open, high, low, close, volume]. */
export type Row = (string | number)[];

export type StockBase = {
  token: number; tick: number;
  avgValue: number; // average daily traded value over the window (Rs)
  slots: Record<string, number>; // "09:35" -> average volume of that 5-minute candle over the window
  yHigh: number; // last day's high
  lastClose: number;
  days: number;
};
/** builtFor = the trading day this baseline is meant for (it only uses days before it); asOf = newest day of history in it. */
export type Baseline = { builtFor: string; asOf: string; days: number; stocks: Record<string, StockBase> };

const dateOf = (r: Row) => String(r[0]).slice(0, 10);
const slotOfRow = (r: Row) => String(r[0]).slice(11, 16);

/**
 * A.2-A.3 from 5-minute candles: average daily traded value and the normal volume of every 5-minute slot over the
 * last `days` trading days BEFORE `before` (YYYY-MM-DD). A slot with no candle on a day counts as zero volume that day.
 */
export function summarize(rows: Row[], days: number, before: string): Omit<StockBase, "token" | "tick"> | null {
  const byDay = new Map<string, Row[]>();
  for (const r of rows) { const d = dateOf(r); if (d < before) (byDay.get(d) ?? byDay.set(d, []).get(d)!).push(r); }
  const dates = [...byDay.keys()].sort().slice(-days);
  if (!dates.length) return null;
  const slots: Record<string, number> = {};
  let value = 0;
  for (const d of dates) for (const r of byDay.get(d)!) {
    const v = Number(r[5]);
    slots[slotOfRow(r)] = (slots[slotOfRow(r)] ?? 0) + v;
    value += Number(r[4]) * v;
  }
  for (const k of Object.keys(slots)) slots[k] = Math.round(slots[k] / dates.length);
  const last = byDay.get(dates[dates.length - 1])!;
  return { avgValue: Math.round(value / dates.length), slots, yHigh: Math.max(...last.map((r) => Number(r[2]))), lastClose: Number(last[last.length - 1][4]), days: dates.length };
}

export type BaselineDeps = {
  instruments(token: string): Promise<{ token: number; symbol: string; name?: string; tickSize: number }[]>;
  quotes(token: string, symbols: string[]): Promise<Record<string, { last_price: number; upper_circuit_limit?: number; lower_circuit_limit?: number; ohlc: { close: number } }>>;
  history(token: string, instrumentToken: number, from: string, to: string): Promise<Row[]>;
  sleep?(ms: number): Promise<void>;
};

const file = (dir: string) => path.join(dir, "breakout-baseline.json");

export function loadBaseline(dir: string): Baseline | null {
  try { return JSON.parse(readFileSync(file(dir), "utf8")); } catch { return null; }
}

/**
 * Build the stock list and volume baseline. Meant to run after the close (Kite's historical API is rate-limited to
 * ~3 calls/second, so ~1,000 stocks take several minutes). `forDate` = the trading day it is for (IST); only days before it are used
 * (after the close, pass tomorrow so today's candles are included).
 */
export async function buildBaseline(token: string, d: BaselineDeps, cfg: BCfg, forDate: string, dir: string, log: (m: string) => void): Promise<Baseline> {
  const today = forDate;
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  // A.1: ordinary equity (EQ series; -BE/-BZ/T2T and SME series are excluded by their suffix).
  const inst = (await d.instruments(token)).filter((i) => !ODD_SERIES.test(i.symbol) && !isFund(i.name));
  const q = await d.quotes(token, inst.map((i) => i.symbol));
  const cands = inst.filter((i) => {
    const v = q[`NSE:${i.symbol}`]; const px = v?.last_price || v?.ohlc?.close;
    if (!px || px < cfg.minPrice || px > cfg.maxPrice) return false;
    const band = bandOf(v.upper_circuit_limit, v.ohlc?.close);
    return band !== null && cfg.bands.includes(band);
  });
  log(`Baseline: ${inst.length} EQ stocks, ${cands.length} priced Rs ${cfg.minPrice}-${cfg.maxPrice} with a ${cfg.bands.join("/")}% circuit band; loading 5-minute history`);
  const from = new Date(Date.parse(`${today}T00:00:00+05:30`) - 40 * 86400_000);
  const fromS = `${new Date(from.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10)} 09:00:00`;
  const toS = `${new Date(Date.parse(`${today}T00:00:00+05:30`) - 86400_000 + 5.5 * 3600e3).toISOString().slice(0, 10)} 23:59:59`;
  const stocks: Record<string, StockBase> = {};
  let asOf = "", failed = 0, lastErr = "";
  for (let i = 0; i < cands.length; i++) {
    const c = cands[i];
    try {
      const rows = await d.history(token, c.token, fromS, toS);
      const s = summarize(rows, cfg.baselineDays, today);
      if (s && s.avgValue >= cfg.minAvgValue && s.days >= Math.min(10, cfg.baselineDays)) {
        stocks[c.symbol] = { token: c.token, tick: c.tickSize || 0.05, ...s };
        const last = rows.length ? dateOf(rows[rows.length - 1]) : "";
        if (last > asOf && last < today) asOf = last;
      }
    } catch (e) { failed++; lastErr = (e as Error).message; }
    await sleep(350);
    if (i % 200 === 199) log(`Baseline: ${i + 1}/${cands.length} loaded, ${Object.keys(stocks).length} pass the Rs ${r2(cfg.minAvgValue / 1e7)} Cr average value rule`);
  }
  const b: Baseline = { builtFor: forDate, asOf, days: cfg.baselineDays, stocks };
  mkdirSync(dir, { recursive: true });
  writeFileSync(file(dir) + ".tmp", JSON.stringify(b));
  renameSync(file(dir) + ".tmp", file(dir));
  log(`Baseline ready: ${Object.keys(stocks).length} stocks (history to ${asOf})${failed ? `; ${failed} failed (${lastErr})` : ""}`);
  return b;
}

export type UStock = StockBase & { symbol: string; prevClose: number; upperCircuit: number; lowerCircuit: number };

/** 1.5 + the morning re-check: today's previous close and both circuit limits, band still 10/20%, price still in range. */
export async function morningList(token: string, b: Baseline, d: Pick<BaselineDeps, "quotes">, cfg: BCfg): Promise<{ list: UStock[]; dropped: number }> {
  const syms = Object.keys(b.stocks);
  const q = await d.quotes(token, syms);
  const list: UStock[] = [];
  for (const s of syms) {
    const v = q[`NSE:${s}`]; const prev = v?.ohlc?.close;
    if (!prev || prev < cfg.minPrice || prev > cfg.maxPrice || !v.upper_circuit_limit || !v.lower_circuit_limit) continue;
    const band = bandOf(v.upper_circuit_limit, prev);
    if (band === null || !cfg.bands.includes(band)) continue;
    list.push({ ...b.stocks[s], symbol: s, prevClose: prev, upperCircuit: v.upper_circuit_limit, lowerCircuit: v.lower_circuit_limit });
  }
  list.sort((a, c) => c.avgValue - a.avgValue);
  return { list: list.slice(0, cfg.maxSubscribe), dropped: syms.length - list.length };
}
