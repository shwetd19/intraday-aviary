// See the dashboard without a Zerodha account:  npm run demo
// Everything shown is MADE UP (invented stocks, random prices). It is written to .demo-data/, never to data/. The trading engines are off
// and no Kite keys are passed on, so nothing here can reach a broker. The app's login check is unchanged: this script saves a random
// token in .demo-data/ and gives your browser the matching cookie, for 127.0.0.1 only.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";

const ROOT = path.resolve(import.meta.dirname, ".."), DIR = path.join(ROOT, ".demo-data"), HOST = "127.0.0.1";
const PORT = Number(process.env.DEMO_PORT) || 3100, DOOR = PORT + 1;
const BOTS = { owl: [5, "short"], heron: [6], magpie: [14], lark: [5, "long"], finch: [5], albatross: [9], breakout: [3] };
const STOCKS = ["NIMBUSTEX", "TEAKWOOD", "ORBITCHEM", "SAFFRONIX", "MONSOONEN", "BANYANFIN", "COPPERLEAF", "INDUSGLASS", "PEACOCKAU", "GANGESPOW", "LOTUSPHAR", "HIMALSTEEL"];

let seed = 11; // fixed, so everyone sees the same demo
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const r2 = (x) => Math.round(x * 100) / 100;
const fees = (b, s) => { const br = Math.min(20, b * 3e-4) + Math.min(20, s * 3e-4), ex = (b + s) * 3.07e-5, se = (b + s) * 1e-6; return br + s * 2.5e-4 + ex + se + b * 3e-5 + 0.18 * (br + ex + se); };
const istDate = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const at = (date, min) => new Date(Date.parse(`${date}T00:00:00+05:30`) + min * 60000).toISOString();

// Today's trades end before "now" (in market hours), so the chart does not show the future.
const istMin = Math.floor(((Date.now() + 19800000) % 864e5) / 60000), TODAY = istDate(new Date());
const fit = (date, min) => (date === TODAY && istMin > 580 && istMin < 910 ? 560 + ((min - 560) * (istMin - 562)) / 350 : min);

function makeTrade(date, side) {
  const short = (side ?? (rnd() < 0.35 ? "short" : "long")) === "short", entry = r2(80 + rnd() * 900), qty = Math.max(1, Math.floor(10000 / entry));
  const win = rnd() < 0.42, move = win ? 0.3 + rnd() * 2.6 : -(0.3 + rnd() * 1.7); // about 0% on average before charges, as in the real tests
  const exit = r2(entry * (1 + ((short ? -1 : 1) * move) / 100)), t0 = 560 + Math.floor(rnd() * 290), t1 = t0 + 3 + Math.floor(rnd() * 55);
  const start = Math.floor(fit(date, t0)), held = Math.max(1, Math.floor(fit(date, t1)) - start);
  const buy = (short ? exit : entry) * qty, sell = (short ? entry : exit) * qty, fee = fees(buy, sell);
  return { symbol: STOCKS[Math.floor(rnd() * STOCKS.length)], side: short ? "short" : "long", live: false, qty, entry, exit, pnl: r2(sell - buy - fee), fees: r2(fee), held,
    whyBuy: "Demo: a made-up signal", reason: win ? "Demo: trailing stop hit in profit" : "Demo: stop hit", entryT: at(date, start), exitT: at(date, start + held) };
}

fs.rmSync(DIR, { recursive: true, force: true });
const days = [];
for (let t = Date.now() - 864e5; days.length < 14; t -= 864e5) { const d = new Date(t); if (![0, 6].includes(new Date(`${istDate(d)}T12:00:00Z`).getUTCDay())) days.unshift(istDate(d)); }
days.push(TODAY);
for (const [bot, [n, side]] of Object.entries(BOTS)) {
  const dir = bot === "breakout" ? DIR : path.join(DIR, "shadow", bot); fs.mkdirSync(dir, { recursive: true });
  for (const date of days) {
    const trades = Array.from({ length: Math.max(1, n - Math.floor(rnd() * 3)) }, () => makeTrade(date, side)).sort((a, b) => a.exitT.localeCompare(b.exitT));
    const positions = [];
    if (date === days.at(-1) && ["heron", "magpie", "albatross"].includes(bot)) {
      const t = makeTrade(date, "long"), last = r2(t.entry * (1 + (rnd() * 3 - 0.8) / 100)), best = Math.max(last, r2(t.entry * 1.012));
      positions.push({ symbol: t.symbol, side: "long", live: false, state: "open", qty: t.qty, entry: t.entry, last, best, stop: r2(best * 0.98), entryT: Date.parse(at(date, Math.floor(fit(date, 880)))), why: "Demo: a made-up signal" });
    }
    fs.writeFileSync(path.join(dir, `trader-${date}.json`), JSON.stringify({ date, engine: "demo", trades, positions }));
    fs.writeFileSync(path.join(dir, `activity-${date}.jsonl`), trades.flatMap((t) => [
      { t: t.entryT, type: "entry", msg: `PAPER ${t.side === "short" ? "short" : "buy"} ${t.qty} ${t.symbol} @ ${t.entry} (demo)`, symbol: t.symbol },
      { t: t.exitT, type: "exit", msg: `PAPER closed ${t.symbol} @ ${t.exit}, net ${t.pnl} (demo)`, symbol: t.symbol },
    ]).sort((a, b) => a.t.localeCompare(b.t)).map((x) => JSON.stringify(x)).join("\n") + "\n");
  }
}
fs.writeFileSync(path.join(DIR, "trader-control.json"), JSON.stringify({ mode: "paper", paused: false }));
const token = randomBytes(24).toString("hex");
fs.writeFileSync(path.join(DIR, "token.json"), JSON.stringify({ token, savedAt: Date.now() }), { mode: 0o600 });
if (process.argv.includes("--data-only")) { console.log(`Demo data written to ${DIR}`); process.exit(0); }

// Empty values win over .env, so a real key in your .env is not used here.
const off = Object.fromEntries(["KITE_API_KEY", "KITE_API_SECRET", "DATABASE_URL", "SUPABASE_URL", "SUPABASE_SECRET_KEY", "NOTIFY_NTFY_TOPIC", "EXPECTED_IP"].map((k) => [k, ""]));
const next = createRequire(import.meta.url).resolve("next/dist/bin/next");
const app = spawn(process.execPath, [next, "dev", "-H", HOST, "-p", String(PORT)], { cwd: ROOT, stdio: "inherit",
  env: { ...process.env, ...off, DATA_DIR: DIR, AUTO_TRADER: "false", SIGNAL_LOGGER: "false", DRY_RUN: "true", TRADER_MODE: "paper", TRADER_CAPITAL: "10000", NEXT_PUBLIC_DEMO: "1" } });
const door = http.createServer((_, res) => res.writeHead(302, { "Set-Cookie": `kite_at=${token}; Path=/; HttpOnly; SameSite=Lax`, Location: `http://${HOST}:${PORT}/activity` }).end());
door.on("error", (e) => { console.error(`Port ${DOOR} is not free (${e.code}). Try DEMO_PORT=3200 npm run demo`); app.kill(); process.exitCode = 1; });
door.listen(DOOR, HOST, () => console.log(`\n  Demo with made-up data. Open  http://${HOST}:${DOOR}\n  Ctrl+C stops it.\n`));
app.on("exit", (c) => { door.close(); process.exit(process.exitCode || (c ?? 0)); });
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => app.kill(s));
