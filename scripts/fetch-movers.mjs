// Research data (read-only Kite calls): 1-minute candles of the days' big movers, to replay exit rules offline.
// Run inside the app container:  node scripts/fetch-movers.mjs [days=12]
// Writes /app/data/research/movers-YYYY-MM-DD.jsonl (one line per stock-day) and daily-all.json.
import fs from "node:fs";
import path from "node:path";

const DIR = path.join(process.env.DATA_DIR ?? "data", "research");
fs.mkdirSync(DIR, { recursive: true });
const tok = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR ?? "data", "token.json"), "utf8"));
const at = tok.access_token ?? tok.accessToken ?? tok.token;
const H = { "X-Kite-Version": "3", Authorization: `token ${process.env.KITE_API_KEY}:${at}` };
const DAYS = Number(process.argv[2] ?? 12);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => { console.log(new Date().toISOString().slice(11, 19), m); fs.appendFileSync(path.join(DIR, "fetch.log"), m + "\n"); };

async function get(p, tries = 4) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch("https://api.kite.trade" + p, { headers: H, signal: AbortSignal.timeout(20000) });
      const t = await r.text();
      if (p.startsWith("/instruments/NSE")) return t;
      const j = JSON.parse(t);
      if (j.status === "success") return j.data;
      if (r.status === 429 || /Too many/i.test(j.message)) { await sleep(1500 * (i + 1)); continue; }
      throw new Error(j.message);
    } catch (e) { if (i === tries - 1) throw e; await sleep(1000 * (i + 1)); }
  }
}

const odd = /-(SM|ST|BE|BZ|BT|GB|GS|IL|IT|[A-Z]\d)$/;
const csv = await get("/instruments/NSE");
const [head, ...rows] = csv.trim().split("\n");
const cols = head.split(",");
const ix = (c) => cols.indexOf(c);
const inst = [];
for (const row of rows) {
  const f = row.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map((s) => s.replace(/,$/, "").replace(/^"|"$/g, ""));
  if (f[ix("instrument_type")] !== "EQ" || f[ix("segment")] !== "NSE" || odd.test(f[ix("tradingsymbol")])) continue;
  inst.push({ token: +f[ix("instrument_token")], symbol: f[ix("tradingsymbol")] });
}
// price filter from quotes
const q = {};
for (let i = 0; i < inst.length; i += 500) {
  const qs = inst.slice(i, i + 500).map((x) => "i=" + encodeURIComponent("NSE:" + x.symbol)).join("&");
  Object.assign(q, await get("/quote/ohlc?" + qs));
  await sleep(400);
}
const cands = inst.filter((x) => { const v = q["NSE:" + x.symbol]; const p = v?.last_price; return p >= 20 && p <= 5000; });
log(`${inst.length} EQ, ${cands.length} priced 20-5000; fetching daily candles`);

const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const from = new Date(Date.now() - (DAYS * 2 + 10) * 86400e3).toISOString().slice(0, 10);
const daily = {};
let n = 0;
for (const c of cands) {
  try {
    const d = await get(`/instruments/historical/${c.token}/day?from=${from}+00:00:00&to=${today}+23:59:59`);
    daily[c.symbol] = { token: c.token, d: d.candles.map((k) => [String(k[0]).slice(0, 10), k[1], k[2], k[3], k[4], k[5]]) };
  } catch (e) { /* skip */ }
  if (++n % 250 === 0) log(`daily ${n}/${cands.length}`);
  await sleep(340);
}
fs.writeFileSync(path.join(DIR, "daily-all.json"), JSON.stringify(daily));
const dates = [...new Set(Object.values(daily).flatMap((s) => s.d.map((k) => k[0])))].sort().slice(-DAYS);
log(`days: ${dates.join(", ")}`);

for (const date of dates) {
  const file = path.join(DIR, `movers-${date}.jsonl`);
  if (fs.existsSync(file)) continue;
  const movers = [];
  for (const [sym, s] of Object.entries(daily)) {
    const i = s.d.findIndex((k) => k[0] === date);
    if (i < 1) continue;
    const prev = s.d[i - 1][4], [, o, h, l, c, v] = s.d[i];
    if (c * v < 2e7) continue; // under Rs 2 Cr traded that day
    if (h >= prev * 1.04 || l <= prev * 0.93) movers.push({ sym, token: s.token, prev, o, h, l, c, v });
  }
  log(`${date}: ${movers.length} movers`);
  const out = [];
  for (const m of movers) {
    try {
      const d = await get(`/instruments/historical/${m.token}/minute?from=${date}+09:15:00&to=${date}+15:30:00`);
      out.push(JSON.stringify({ date, ...m, m: d.candles.map((k) => [String(k[0]).slice(11, 16), k[1], k[2], k[3], k[4], k[5]]) }));
    } catch (e) { log(`${m.sym}: ${e.message}`); }
    await sleep(340);
  }
  fs.writeFileSync(file, out.join("\n") + "\n");
}
log("done");
