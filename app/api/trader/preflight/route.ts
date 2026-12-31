import { isOwner } from "../../../../lib/auth";
import { NextResponse } from "next/server";
import * as kite from "../../../../lib/kite";
import { istParts } from "../../../../lib/ist";
import { readControl, tcfg } from "../../../../lib/trader";
import { dataDir, loadToken } from "../../../../lib/tokenStore";
import { bcfg } from "../../../../lib/breakout/rules";
import { loadBaseline } from "../../../../lib/breakout/baseline";

export const dynamic = "force-dynamic";
type Check = { name: string; ok: boolean; detail: string };

export async function GET() {
  if (!(await isOwner())) return NextResponse.json({ error: "Not logged in" }, { status: 401 });
  const out: Check[] = [];
  const add = (name: string, ok: boolean, detail: string) => out.push({ name, ok, detail });
  const cfg = tcfg();
  const ctl = readControl(dataDir());
  const t = istParts(new Date());

  add("Auto-trader switched on", process.env.AUTO_TRADER === "true", process.env.AUTO_TRADER === "true" ? "AUTO_TRADER=true" : "AUTO_TRADER is not true on the server");
  const token = loadToken();
  add("Login saved on server", !!token, token ? "today's Zerodha token is stored" : "no valid token - log out and log in again");
  const clock = `${t.weekday} ${String(Math.floor(t.minutes / 60)).padStart(2, "0")}:${String(t.minutes % 60).padStart(2, "0")}`;
  if (process.env.TRADER_ENGINE === "legacy") {
    add("Mode and size", true, `LEGACY engine · ${ctl.mode.toUpperCase()}${ctl.paused ? " (paused)" : ""}, size ${Math.round((ctl.scale ?? 0.5) * 100)}%; risk/trade ₹${Math.round(cfg.riskPerTrade * (ctl.scale ?? 0.5))}, day loss limit ₹${cfg.killLoss}, budget ₹${cfg.capital}`);
    add("Market clock (IST)", true, `${clock} - entries ${Math.floor(cfg.entryFrom / 60)}:${String(cfg.entryFrom % 60).padStart(2, "0")} to ${Math.floor(cfg.entryTo / 60)}:00, flat by 15:10`);
  } else {
    const b = bcfg();
    const liveOn = process.env.TRADER_BREAKOUT_LIVE === "true";
    add("Mode and size", true, `Breakout rules · page mode ${ctl.mode.toUpperCase()}${ctl.mode === "live" && !liveOn ? " (runs as PAPER: TRADER_BREAKOUT_LIVE is not true)" : ""}${ctl.paused ? " (paused)" : ""}; ${b.shorts ? "long + short" : "long only"}; risk/trade ${b.riskPct}% = ₹${Math.round((b.capital * b.riskPct) / 100)}, max ${b.maxPositions} open, no new trades after -₹${Math.round((b.capital * b.dayLossPct) / 100)} realised or ${b.maxLosers} losers, capital ₹${b.capital}`);
    add("Market clock (IST)", true, `${clock} - signals on 5-minute candle closes 09:30 to 14:30, flat by 15:10`);
    const base = loadBaseline(dataDir());
    add("Stock list + 20-day volume baseline", !!base && Object.keys(base.stocks).length > 0, base ? `${Object.keys(base.stocks).length} stocks, for ${base.builtFor}, history to ${base.asOf}` : "not built yet: it builds after 15:45 (or in the morning when missing) once you are logged in; takes several minutes");
  }

  // Which IP does Zerodha see?
  const expected = process.env.EXPECTED_IP ?? "";
  try {
    const ip = (await (await fetch("https://api.ipify.org?format=text", { signal: AbortSignal.timeout(6000) })).text()).trim();
    add("Orders leave from the registered IP", !!expected && ip === expected, !expected ? `server shows ${ip}; set EXPECTED_IP in .env to the IP you registered in the Kite developer console (Profile > IP Whitelist)` : ip === expected ? `${ip} matches the IP registered with Zerodha` : `server shows ${ip} but registered IP is ${expected} - orders will be refused`);
  } catch (e) { add("Orders leave from the registered IP", false, `could not check: ${(e as Error).message}`); }

  if (token) {
    try { const bal = await kite.liveBalance(token); add("Zerodha login works + balance", true, `free balance ₹${bal.toFixed(2)}${bal < cfg.capital ? ` (less than the ₹${cfg.capital} budget - the bot will use only what is free)` : ""}`); }
    catch (e) { add("Zerodha login works + balance", false, (e as Error).message); }
    try {
      const q = (await kite.quotes(token, ["INFY"]))["NSE:INFY"];
      const okq = !!(q && q.last_price && q.average_price !== undefined && q.depth?.buy?.length && q.depth?.sell?.length && q.upper_circuit_limit !== undefined);
      add("Market data has everything the bot needs", okq, okq ? `INFY ₹${q.last_price}: depth, VWAP and circuit limits present` : "quote is missing depth/VWAP/circuit fields");
      if (q?.last_price) {
        try { const m = await kite.orderMargin(token, { symbol: "INFY", qty: 1, price: q.last_price }); add("Margin calculator works", true, `1 INFY intraday needs ₹${m.total.toFixed(2)} (leverage ${m.leverage}x)`); }
        catch (e) { add("Margin calculator works", false, (e as Error).message); }
      }
    } catch (e) { add("Market data has everything the bot needs", false, (e as Error).message); }
    try {
      const inst = (await kite.nseEquities(token)).find((i) => i.symbol === "INFY");
      const d = (ms: number, end: boolean) => `${istParts(new Date(ms)).date} ${end ? "23:59:59" : "00:00:00"}`;
      const c = inst ? await kite.historicalDaily(token, inst.token, d(Date.now() - 40 * 86400_000, false), d(Date.now() - 86400_000, true)) : [];
      add("Volume history works (needed for runner mode)", c.length >= 5, c.length >= 5 ? `INFY: ${c.length} past days of volume found` : "no history returned - runner mode and volume sizing will stay off (the bot still trades with the other rules)");
    } catch (e) { add("Volume history works (needed for runner mode)", false, `${(e as Error).message} - runner mode will stay off`); }
    try { const o = await kite.orders(token); add("Orders access", true, `${o.length} order(s) today in the account`); } catch (e) { add("Orders access", false, (e as Error).message); }
  }

  const dbUrl = process.env.SUPABASE_URL, dbKey = process.env.SUPABASE_SECRET_KEY;
  if (process.env.DATABASE_URL) { // the Postgres container next to the app
    try {
      const { Pool } = await import("pg");
      const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
      try {
        const n = (await pool.query("select (select count(*) from public.trades) + (select count(*) from public.shadow_trades) as n")).rows[0].n;
        add("Database reachable", true, `local Postgres is up; ${n} trade(s) saved so far`);
      } finally { await pool.end(); }
    } catch (e) { add("Database reachable", false, `local Postgres: ${(e as Error).message}`); }
  } else if (dbUrl && dbKey) {
    try {
      const r = await fetch(`${dbUrl.replace(/\/$/, "")}/rest/v1/knowledge_notes?select=id&limit=1`, { headers: { apikey: dbKey }, signal: AbortSignal.timeout(6000) });
      add("Database reachable", r.ok, r.ok ? "trades and activity will be saved" : `HTTP ${r.status}`);
    } catch (e) { add("Database reachable", false, (e as Error).message); }
  } else add("Database reachable", false, "SUPABASE_URL / SUPABASE_SECRET_KEY not set (trading still works; nothing is saved to the database)");

  return NextResponse.json({ allOk: out.every((c) => c.ok), checks: out });
}
