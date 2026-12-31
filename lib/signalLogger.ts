import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import * as kite from "./kite";
import { findCandidates } from "./strategy";
import { dataDir, loadToken } from "./tokenStore";

type Row = { t: string; s: string; p: number; chg: number; bq: number; sq: number; imb: number; dimb: number; spr: number; vol: number };

function istNow() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata", hour12: false, weekday: "short",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    }).formatToParts(new Date()).map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute), weekday: parts.weekday };
}

const marketOpen = () => {
  const { minutes, weekday } = istNow();
  return weekday !== "Sat" && weekday !== "Sun" && minutes >= 9 * 60 + 15 && minutes <= 15 * 60 + 30;
};

const ratio = (a: number, b: number) => (a + b > 0 ? (a - b) / (a + b) : 0);

let started = false;
let tickNo = 0;
const watch = new Map<string, number>(); // symbol -> change % when added
let watchDate = "";

async function tick() {
  if (!marketOpen()) return;
  const token = loadToken();
  if (!token) return;
  const { date } = istNow();
  if (date !== watchDate) { watch.clear(); watchDate = date; tickNo = 0; }

  // Refresh the candidate list every 5 minutes (full scan is ~21 API calls).
  if (tickNo++ % 5 === 0) {
    const { candidates } = await findCandidates(token);
    for (const c of candidates) watch.set(c.symbol, c.changePct);
  }
  const symbols = [...watch.entries()].sort((a, b) => b[1] - a[1]).slice(0, 150).map(([s]) => s);
  if (!symbols.length) return;

  const q = await kite.quotes(token, symbols);
  const now = new Date().toISOString();
  const lines: string[] = [];
  for (const s of symbols) {
    const v = q[`NSE:${s}`];
    if (!v?.last_price || !v.ohlc?.close) continue;
    const b5 = (v.depth?.buy ?? []).reduce((a, d) => a + d.quantity, 0);
    const s5 = (v.depth?.sell ?? []).reduce((a, d) => a + d.quantity, 0);
    const bid = v.depth?.buy?.[0]?.price ?? 0;
    const ask = v.depth?.sell?.[0]?.price ?? 0;
    const row: Row = {
      t: now, s, p: v.last_price,
      chg: Math.round(((v.last_price - v.ohlc.close) / v.ohlc.close) * 10000) / 100,
      bq: v.buy_quantity ?? 0, sq: v.sell_quantity ?? 0,
      imb: Math.round(ratio(v.buy_quantity ?? 0, v.sell_quantity ?? 0) * 1000) / 1000,
      dimb: Math.round(ratio(b5, s5) * 1000) / 1000,
      spr: bid && ask ? Math.round(((ask - bid) / v.last_price) * 10000) / 100 : 0,
      vol: v.volume ?? 0,
    };
    lines.push(JSON.stringify(row));
  }
  if (lines.length) {
    mkdirSync(dataDir(), { recursive: true });
    appendFileSync(path.join(dataDir(), `signals-${date}.jsonl`), lines.join("\n") + "\n");
  }
}

export function startLogger() {
  if (started) return;
  started = true;
  let running = false;
  console.log("signal logger started (1 min interval, market hours only)");
  setInterval(async () => {
    if (running) return;
    running = true;
    try { await tick(); } catch (e) { console.error("signal logger:", (e as Error).message); }
    finally { running = false; }
  }, 60_000);
}
