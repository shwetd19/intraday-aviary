import * as kite from "./kite";
import { ODD_SERIES } from "./strategy";
import { dataDir, loadToken } from "./tokenStore";
import type { Deps } from "./trader";
import { persist, saveSnapshot } from "./db";
import { setScan, type ScanRow } from "./scanCache";
import { istParts } from "./ist";
import { getAdv } from "./advStore";
import { rvolOf } from "./rvol";
import { breadthOf, recordScan } from "./recorder";
import { recordNews } from "./news";
import { getBasket } from "./basketStore";

let runnerNote = "";
let typicalRatio = 1;
let cache: { at: number; symbols: string[]; tokens: Map<string, number>; ticks: Map<string, number> } | null = null;

// Short-lived shared quote cache: the live bot fills it, paper experiments read from it (no extra API load).
const qcache = new Map<string, { at: number; q: kite.Quote }>();
const remember = (m: Record<string, kite.Quote>) => { const at = Date.now(); for (const [k, v] of Object.entries(m)) qcache.set(k, { at, q: v }); };

/** Test helper: pre-load quotes into the shared cache. */
export const seedQuotes = remember;

export async function cachedQuotes(token: string, symbols: string[], maxAgeMs = 4000): Promise<Record<string, kite.Quote>> {
  const now = Date.now();
  const stale = symbols.filter((s) => { const c = qcache.get(`NSE:${s}`); return !c || now - c.at > maxAgeMs; });
  if (stale.length) remember(await kite.quotes(token, stale));
  const out: Record<string, kite.Quote> = {};
  for (const s of symbols) { const c = qcache.get(`NSE:${s}`); if (c) out[`NSE:${s}`] = c.q; }
  return out;
}

const r2 = (x: number) => Math.round(x * 100) / 100;

export const realDeps: Deps = {
  persist,
  adv: (s) => getAdv().get(s),
  note: () => runnerNote,
  typicalRvol: () => typicalRatio,
  tickOf: (s) => cache?.ticks.get(s) ?? 0.05,
  token: loadToken,
  now: () => new Date(),
  dir: dataDir,
  async universe(token, cfg) {
    if (!cache || Date.now() - cache.at > 12 * 3600_000) {
      const inst = (await kite.nseEquities(token)).filter((i) => !ODD_SERIES.test(i.symbol));
      cache = { at: Date.now(), symbols: inst.map((i) => i.symbol), tokens: new Map(inst.map((i) => [i.symbol, i.token])), ticks: new Map(inst.map((i) => [i.symbol, i.tickSize])) };
    }
    const q = await kite.quotes(token, cache.symbols);
    const rows: ScanRow[] = [];
    const rec: { s: string; q: kite.Quote; chg: number }[] = [];
    const core: { s: string; chg: number }[] = [];
    const losers: { s: string; chg: number }[] = [];
    for (const [key, v] of Object.entries(q)) {
      const prev = v.ohlc?.close;
      if (!prev || !v.last_price) continue;
      const s = key.replace("NSE:", "");
      const chg = ((v.last_price - prev) / prev) * 100;
      const tcr = ((v.volume ?? 0) * v.last_price) / 1e7;
      const nearCircuit = !!(v.upper_circuit_limit && v.last_price >= v.upper_circuit_limit * 0.985);
      if (v.last_price >= cfg.minPrice && v.last_price <= cfg.maxPrice && tcr >= 1) {
        const row: ScanRow = { s, p: v.last_price, chg: r2(chg), vol: v.volume ?? 0, tcr: r2(tcr), nearCircuit };
        if (chg >= 0 && chg <= 12) {
          const b5 = (v.depth?.buy ?? []).reduce((a, d) => a + d.quantity, 0), s5 = (v.depth?.sell ?? []).reduce((a, d) => a + d.quantity, 0);
          const bid = v.depth?.buy?.[0]?.price ?? 0, ask = v.depth?.sell?.[0]?.price ?? 0;
          row.avg = v.average_price; row.dimb = b5 + s5 > 0 ? r2((b5 - s5) / (b5 + s5)) : 0; row.spr = bid && ask ? r2(((ask - bid) / v.last_price) * 100) : undefined;
          if (chg >= 0.5 && tcr >= 3) rec.push({ s, q: v, chg });
        }
        rows.push(row);
      }
      // ---- the live bot's own selection (unchanged rules) ----
      if (v.last_price < cfg.minPrice || v.last_price > cfg.maxPrice) continue;
      if ((v.volume ?? 0) * v.last_price < cfg.minTurnover) continue;
      if (nearCircuit) continue;
      // Weak stocks for the short side (always collected; only added to the live list when shorts are switched on).
      if (chg <= -(cfg.minChg - 0.5) && chg >= -(cfg.maxChg + 0.3) && !(v.lower_circuit_limit && v.last_price <= v.lower_circuit_limit * 1.015)) losers.push({ s, chg });
      if (chg < cfg.minChg - 0.5 || chg > cfg.maxChg + 0.3) continue;
      core.push({ s, chg });
    }
    const list = core.sort((a, b) => b.chg - a.chg).slice(0, 100).map((r) => r.s);
    const loserList = losers.sort((a, b) => a.chg - b.chg).slice(0, 40).map((r) => r.s);

    // "Runners": stocks trading far above their normal volume. Added to the watchlist even when they are above the usual gain cap.
    try {
      const adv = getAdv();
      const mins = istParts(new Date()).minutes;
      const wide = rows.filter((r) => r.chg >= cfg.minChg && r.chg <= cfg.runnerMaxChg && !r.nearCircuit && r.tcr >= cfg.minTurnover / 1e7);
      adv.want([...wide].sort((a, b) => b.tcr - a.tcr).map((r) => r.s));
      if (cfg.runnerRvol > 0) {
        const have = new Set(list);
        const runners = wide
          .map((r) => ({ s: r.s, rv: rvolOf(r.vol, adv.get(r.s), mins) }))
          .filter((r) => r.rv !== null && r.rv >= cfg.runnerRvol && !have.has(r.s))
          .sort((a, b) => (b.rv ?? 0) - (a.rv ?? 0)).slice(0, 15);
        list.push(...runners.map((r) => r.s));
        const all = wide.map((r) => rvolOf(r.vol, adv.get(r.s), mins)).filter((x): x is number => x !== null).sort((a, b) => a - b);
        const med = all.length ? all[Math.floor(all.length / 2)] : null;
        if (med !== null) typicalRatio = med;
        runnerNote = `${runners.length} extra high-volume stocks added; volume baseline known for ${adv.size()} stocks (${adv.pending()} still loading${adv.failures ? `, ${adv.failures} failed: ${adv.lastError}` : ""})${med !== null ? `; typical volume ratio ${med}x` : ""}`;
      } else runnerNote = "";
    } catch (e) { console.error("runner scan:", (e as Error).message); }

    // Share the scan with the paper experiments and keep a record of what the market was doing.
    try {
      setScan({ at: Date.now(), rows, core: [...list], losers: loserList, tokens: cache.tokens });
      const byS = new Map(rows.map((r) => [r.s, r]));
      const gainers = [...rows].sort((a, b) => b.chg - a.chg).slice(0, 25).map((r) => ({ s: r.s, chg: r.chg, p: r.p, tcr: r.tcr, circ: r.nearCircuit }));
      const top = list.map((s) => byS.get(s)).filter(Boolean).map((r) => ({ s: r!.s, chg: r!.chg, p: r!.p, tcr: r!.tcr }));
      const now = new Date();
      // Paper-only data collection (guarded: can never affect trading).
      const bre = breadthOf(rows.map((r) => r.chg));
      recordScan(dataDir(), istParts(now).date, now.toISOString(), rec, bre);
      recordNews(dataDir(), istParts(now).date);
      getBasket()?.onScan(rows, now.getTime(), istParts(now).minutes, bre);
      saveSnapshot({ at: now.toISOString(), date: istParts(now).date, top, gainers }).catch((e) => console.error("db snapshot:", (e as Error).message));
    } catch (e) { console.error("scan share:", (e as Error).message); }
    if (cfg.shorts !== "off") list.push(...loserList.filter((x) => !list.includes(x)));
    return list;
  },
  quotes: async (token, symbols) => { const m = await kite.quotes(token, symbols); remember(m); return m; },
  orders: kite.orders,
  place: kite.placeOrder,
  cancel: kite.cancelOrder,
  modify: kite.modifyOrder,
  brokerPositions: kite.positions,
  margins: kite.liveBalance,
  orderMargin: kite.orderMargin,
};
