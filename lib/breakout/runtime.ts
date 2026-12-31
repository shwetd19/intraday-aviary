import * as kite from "../kite";
import { istParts } from "../ist";
import { notifyOnce } from "../notify";
import { persist } from "../db";
import { dataDir, loadToken } from "../tokenStore";
import { bcfg, type Candle } from "./rules";
import { buildBaseline, loadBaseline, morningList, type Baseline } from "./baseline";
import { CandleBook } from "./candles";
import { KiteTicker } from "./ticker";
import { BreakoutEngine } from "./engine";
import path from "node:path";
import { shadowStrategyPersist } from "../db";
import { MomentumEngine, mcfg } from "../momentum/engine";
import { momentumList, type MStock } from "../momentum/universe";
import { VARIANTS } from "../momentum/variants";
import { readSetting, writeSetting } from "../momentum/botControl";

const g = globalThis as unknown as { __breakout?: boolean };

/** A bot's page settings, re-read from disk at most once a second (the engines ask on every price tick). */
function cachedSetting(name: string) {
  let at = 0, v: ReturnType<typeof readSetting> | undefined;
  return () => { const n = Date.now(); if (!v || n - at > 1000) { v = readSetting(dataDir(), name); at = n; } return v; };
}

/** Next weekday after an IST date (holidays are not known; a holiday just means one day of the window is missing). */
function nextWeekday(date: string): string {
  let t = Date.parse(`${date}T12:00:00Z`);
  do { t += 86400_000; } while ([0, 6].includes(new Date(t).getUTCDay()));
  return new Date(t).toISOString().slice(0, 10);
}
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000);

/**
 * The breakout bot's day:
 *  - after 15:45: rebuild the stock list + 20-day volume baseline for the next trading day (Kite's history API is slow);
 *  - from 08:45: re-check today's previous close / circuit limits and subscribe to the live feed (full mode);
 *  - 09:15-15:30: build 5-minute candles; run the rules at every candle close; manage orders every second;
 *  - after the close: archive the day.
 */
export function startBreakout() {
  if (g.__breakout) return;
  g.__breakout = true;
  const engine = new BreakoutEngine({
    token: loadToken, now: () => new Date(), dir: dataDir,
    place: kite.placeOrder, cancel: kite.cancelOrder, modify: kite.modifyOrder, orders: kite.orders,
    brokerPositions: kite.positions, orderMargin: kite.orderMargin, liveBalance: kite.liveBalance, persist,
  });
  // The momentum bots, on every tick. Each is PAPER unless you switch that one bot to live on its page for today
  // (settings in data/bots.json, see lib/momentum/botControl.ts). Live lasts one day; the next morning it is paper again.
  const broker = { token: loadToken, place: kite.placeOrder, cancel: kite.cancelOrder, modify: kite.modifyOrder, orders: kite.orders, orderMargin: kite.orderMargin, liveBalance: kite.liveBalance, brokerPositions: kite.positions };
  const momentum = process.env.MOM_ENABLED === "false" ? [] : VARIANTS.map((v) =>
    new MomentumEngine(v.name, { now: () => new Date(), dir: () => path.join(dataDir(), "shadow", v.name), persist: shadowStrategyPersist(v.name), ctl: cachedSetting(v.name), broker, toPaper: () => { writeSetting(dataDir(), v.name, { mode: "paper" }); } }, v.cfg));
  const log = (type: string, msg: string) => { try { engine.log(type, msg); } catch (e) { console.error(msg, e); } };
  const book = new CandleBook(bcfg().bigTradeMult, bcfg().avgTradeWarmupMin);
  const ticker = new KiteTicker(process.env.KITE_API_KEY ?? "", loadToken, (ticks) => {
    const now = Date.now();
    (globalThis as unknown as { __feed?: { at: number; n: number } }).__feed = { at: now, n: ((globalThis as unknown as { __feed?: { n: number } }).__feed?.n ?? 0) + ticks.length }; // for the status light on the website
    const mins = istParts(new Date(now)).minutes;
    const bigs: { token: number; big: NonNullable<ReturnType<CandleBook["onTick"]>> }[] = [];
    if (mins >= 9 * 60 + 15 && mins < 15 * 60 + 30) for (const t of ticks) { const big = book.onTick(t, now); if (big) bigs.push({ token: t.token, big }); }
    try { engine.onTicks(ticks, bigs); } catch (e) { console.error("breakout ticks:", (e as Error).message); }
    for (const m of momentum) { try { m.onTicks(ticks); } catch (e) { console.error(`${m.name} ticks:`, (e as Error).message); } }
  }, log);

  let day = "", prepared = "", building = false, lastWait = 0;
  const tried = new Set<string>(); // each target date is built at most once per process (a failure is not retried in a loop)
  let baseline: Baseline | null = loadBaseline(dataDir());

  const build = (token: string, forDate: string) => {
    building = true; tried.add(forDate);
    log("info", `Building the stock list and 20-day volume baseline for ${forDate} (takes several minutes)`);
    buildBaseline(token, {
      instruments: kite.nseEquities, quotes: kite.quotes,
      history: (tk, inst, from, to) => kite.historical(tk, inst, "5minute", from, to),
    }, bcfg(), forDate, dataDir(), (m) => log("info", m))
      .then((b) => {
        baseline = b;
        // Built during the trading day (it was missing): prepare again so the breakout rules get their stock list too.
        if (prepared === istParts(new Date()).date && b.builtFor === prepared) { prepared = ""; }
      })
      .catch((e) => log("error", `Baseline build failed: ${(e as Error).message}`))
      .finally(() => { building = false; });
  };

  const prepare = async (token: string, date: string) => {
    // No volume baseline (first run, or its build failed): the breakout rules sit out, the paper momentum bots still run.
    const { list, dropped } = baseline ? await morningList(token, baseline, { quotes: kite.quotes }, bcfg()) : { list: [], dropped: 0 };
    if (!baseline) { log("warn", "No volume baseline yet: breakout rules wait for it; the momentum bots run now"); }
    engine.setUniverse(list);
    // The momentum bot has its own, wider list (all liquid-enough EQ stocks, F&O stocks included); the breakout list is the fallback.
    let mlist: MStock[] = list;
    if (momentum.length) {
      try { mlist = await momentumList(token, { instruments: kite.nseEquities, quotes: kite.quotes }, mcfg()); }
      catch (e) { log("warn", `Momentum stock list failed (${(e as Error).message}); using the breakout list`); }
    }
    for (const m of momentum) m.setUniverse(mlist);
    // After a restart mid-day: reload today's candles for stocks we hold, so the 3-candle trailing exit has its history.
    const now = istParts(new Date());
    if (now.minutes > 9 * 60 + 20) for (const tok of new Set(engine.openTokens())) {
      try {
        const rows = await kite.historical(token, tok, "5minute", `${date} 09:15:00`, `${date} 15:30:00`);
        const done = rows.slice(0, -1); // the last one is still forming
        const candles: Candle[] = done.map((r) => ({ t: Date.parse(String(r[0]).slice(0, 19) + "+05:30"), slot: String(r[0]).slice(11, 16), o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5] }));
        book.seed(tok, candles, candles.reduce((a, c) => a + c.v, 0));
      } catch (e) { log("warn", `Could not reload today's candles for an open position: ${(e as Error).message}`); }
    }
    // One Kite connection carries 3000 stocks: open positions first, then the breakout list, then the momentum list.
    const tokens = [...new Set([...engine.openTokens(), ...momentum.flatMap((m) => m.openTokens()), ...list.map((s) => s.token), ...mlist.map((s) => s.token)])].slice(0, 3000);
    ticker.stop();
    ticker.start(tokens);
    if (momentum.length) log("info", `Paper bots (${VARIANTS.map((v) => v.title).join(", ")}) watching ${mlist.length} stocks tick by tick (live feed: ${tokens.length} stocks)`);
    // Paper must not trade what Zerodha would refuse. In the background (about a minute): the bots run meanwhile.
    if (momentum.length) kite.misLeverage(token, mlist.map((s) => s.symbol)).then((m) => {
      for (const b of momentum) b.setMis(m);
      log("info", `Intraday (MIS) allowed in ${Object.values(m).filter((x) => x > 1.05).length} of ${mlist.length} stocks; the paper momentum bots skip the rest`);
    }).catch((e) => log("warn", `Could not read which stocks allow intraday trading (${(e as Error).message}); paper trades are not filtered today`));
    if (baseline) log("info", `Breakout rules ready (long${bcfg().shorts ? " + short" : " only"}): ${list.length} stocks (₹${bcfg().minPrice}-${bcfg().maxPrice}, 10/20% band, ≥₹${bcfg().minAvgValue / 1e7} Cr/day avg value; ${dropped} dropped by today's price/band re-check; baseline history to ${baseline.asOf})`);
  };

  let running = false;
  setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const now = new Date();
      const t = istParts(now);
      if (t.date !== day) { day = t.date; prepared = ""; book.clear(); ticker.stop(); }
      const weekday = !["Sat", "Sun"].includes(t.weekday);
      const token = loadToken();
      if (!weekday) return;
      if (!token) {
        if (t.minutes >= 8 * 60 + 45 && t.minutes < 15 * 60 + 30 && now.getTime() - lastWait > 600_000) {
          lastWait = now.getTime();
          log("warn", "Waiting for Zerodha login (no valid token). Open the site and log in.");
          void notifyOnce(`login-${t.date}`, "Trading bot needs login", "No valid Zerodha token. Open the site and log in, or the bot records nothing today.");
        }
        return;
      }
      // Baseline: after the close build it for the next trading day; in the morning build it only if missing or very old.
      if (!building) {
        const next = nextWeekday(t.date);
        if (t.minutes >= 15 * 60 + 45 && t.minutes < 23 * 60 && baseline?.builtFor !== next && !tried.has(next)) build(token, next);
        else if (t.minutes < 15 * 60 && (!baseline || daysBetween(baseline.builtFor, t.date) > 5) && !tried.has(t.date)) build(token, t.date);
      }
      const market = t.minutes >= 9 * 60 + 15 && t.minutes < 15 * 60 + 30;
      // The paper momentum bots never wait for the (slow) baseline build; the breakout rules need it.
      if (prepared !== t.date && (!building || momentum.length > 0) && (baseline || momentum.length > 0) && t.minutes >= 8 * 60 + 45 && t.minutes < 15 * 60 + 30) {
        try { await prepare(token, t.date); prepared = t.date; } catch (e) { log("error", `Morning preparation failed: ${(e as Error).message}; retrying`); }
      }
      engine.feed.connected = ticker.connected;
      for (const m of momentum) {
        try { m.poll(); } catch (e) { console.error(`${m.name} poll:`, (e as Error).message); }
        try { await m.syncLive(); } catch (e) { console.error(`${m.name} live sync:`, (e as Error).message); }
      }
      if (market && prepared === t.date) {
        const closed = book.closeDue(now.getTime());
        if (closed.length) await engine.onCandles(closed);
        await engine.poll();
        ticker.watchdog();
      } else if (t.minutes >= 15 * 60 + 30) {
        ticker.stop();
        if (t.minutes >= 15 * 60 + 32 && t.minutes < 20 * 60) await engine.afterClose();
      }
    } catch (e) { console.error("breakout:", (e as Error).message); log("error", (e as Error).message); }
    finally { running = false; }
  }, 1000);
  console.log("breakout trader started (Kite WebSocket, 5-minute candles)");
}
