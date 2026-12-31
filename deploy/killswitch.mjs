#!/usr/bin/env node
// Independent broker-side kill switch. Runs OUTSIDE the trading bot, so a crash or freeze in the bot cannot disable it.
// If today's P&L on Zerodha is below -KILLSWITCH_LOSS (default 150): cancel open orders and market-close open MIS positions.
// SAFE BY DEFAULT: it only prints what it WOULD do unless KILLSWITCH_EXECUTE=true. Untested against the live API: dry-run it first.
// Cron (server, Mon-Fri every minute 9:20-15:20 IST = 03:50-09:50 UTC):
//   * 3-9 * * 1-5 cd /opt/intraday-aviary && set -a && . ./.env && set +a && node deploy/killswitch.mjs >> data/killswitch.log 2>&1
import { readFileSync, existsSync, writeFileSync } from "node:fs";

const dir = process.env.DATA_DIR ?? "data";
const key = process.env.KITE_API_KEY;
const limit = Number(process.env.KILLSWITCH_LOSS ?? 150);
const execute = process.env.KILLSWITCH_EXECUTE === "true";
const day = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const lock = `${dir}/killswitch-${day}.lock`;
const log = (m) => console.log(`${new Date().toISOString()} ${m}`);

if (!key) { log("KITE_API_KEY missing"); process.exit(1); }
if (existsSync(lock)) process.exit(0);                       // already fired today
let token;
try { token = JSON.parse(readFileSync(`${dir}/token.json`, "utf8")).token; } catch { log("no token.json (not logged in)"); process.exit(0); }

const call = async (path, init = {}) => {
  const r = await fetch("https://api.kite.trade" + path, { ...init, headers: { "X-Kite-Version": "3", Authorization: `token ${key}:${token}`, ...(init.headers ?? {}) } });
  const j = await r.json();
  if (j.status !== "success") throw new Error(`${path}: ${j.message}`);
  return j.data;
};

const pos = await call("/portfolio/positions");
const pnl = pos.day.reduce((a, p) => a + (p.pnl ?? 0), 0);
log(`day P&L ${pnl.toFixed(2)} (limit -${limit}) execute=${execute}`);
if (pnl > -limit) process.exit(0);

const open = (await call("/orders")).filter((o) => ["OPEN", "TRIGGER PENDING", "AMO REQ RECEIVED"].includes(o.status));
const holds = pos.net.filter((p) => p.product === "MIS" && p.quantity !== 0);
log(`LIMIT HIT: ${open.length} open orders to cancel, ${holds.length} MIS positions to close`);
if (!execute) { log("dry run: nothing sent (set KILLSWITCH_EXECUTE=true to act)"); process.exit(0); }

for (const o of open) { try { await call(`/orders/${o.variety ?? "regular"}/${o.order_id}`, { method: "DELETE" }); log(`cancelled ${o.order_id}`); } catch (e) { log(`cancel failed ${o.order_id}: ${e.message}`); } }
for (const p of holds) {
  const body = new URLSearchParams({ exchange: p.exchange ?? "NSE", tradingsymbol: p.tradingsymbol, transaction_type: p.quantity > 0 ? "SELL" : "BUY", quantity: String(Math.abs(p.quantity)), product: "MIS", order_type: "MARKET", market_protection: "-1", validity: "DAY", tag: "killswitch" });
  try { const d = await call("/orders/regular", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body }); log(`closed ${p.tradingsymbol} order ${d.order_id}`); } catch (e) { log(`close failed ${p.tradingsymbol}: ${e.message}`); }
}
writeFileSync(lock, new Date().toISOString());
