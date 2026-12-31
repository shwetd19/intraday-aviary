// Research data (read-only Kite calls): 1-minute candles of EVERY liquid NSE stock, so rules are tested on stocks that went nowhere too
// (fetch-movers.mjs only keeps stocks that ended up moving 4%+). Kite gives 60 days of minutes per call, ~3 calls a second.
//   docker compose exec -d app node scripts/fetch-minute.mjs [chunks=3]      (needs daily-all.json from fetch-movers.mjs)
// Writes data/research/minute/<chunk>/<SYMBOL>.csv.gz: "YYYY-MM-DDTHH:MM,o,h,l,c,v". Chunk 0 = the latest 60 days. Existing files are kept.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const DATA = process.env.DATA_DIR ?? "data", DIR = path.join(DATA, "research"), OUT = path.join(DIR, "minute");
const tok = JSON.parse(fs.readFileSync(path.join(DATA, "token.json"), "utf8"));
const H = { "X-Kite-Version": "3", Authorization: `token ${process.env.KITE_API_KEY}:${tok.access_token ?? tok.accessToken ?? tok.token}` };
const CHUNKS = Number(process.argv[2] ?? 3);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const day = (ago) => new Date(Date.now() + 5.5 * 3600e3 - ago * 86400e3).toISOString().slice(0, 10);

const csv = await (await fetch("https://api.kite.trade/instruments/NSE", { headers: H })).text();
const funds = new Set(csv.split("\n").map((l) => l.match(/^\d+,\d+,([^,]+),"?([^",]*)/)).filter((m) => m && /\bETF\b|BEES/i.test(m[2])).map((m) => m[1]));
const daily = JSON.parse(fs.readFileSync(path.join(DIR, "daily-all.json"), "utf8"));
const list = Object.entries(daily).filter(([s, v]) => !funds.has(s) && v.d.some((k) => k[4] * k[5] >= 2e7)).map(([s, v]) => ({ s, token: v.token }));
console.log(`${list.length} stocks with a day of Rs 2 Cr+ traded, ${CHUNKS} chunks`);

let next = 0;
const slot = async () => { const t = Math.max(Date.now(), next); next = t + 345; await sleep(t - Date.now()); };
for (let ch = 0; ch < CHUNKS; ch++) {
  const dir = path.join(OUT, String(ch)); fs.mkdirSync(dir, { recursive: true });
  const from = day(ch * 60 + 59), to = day(ch * 60);
  let i = 0, ok = 0, bad = 0;
  const worker = async () => {
    while (i < list.length) {
      const { s, token } = list[i++]; const f = path.join(dir, `${s}.csv.gz`);
      if (fs.existsSync(f)) { ok++; continue; }
      for (let a = 0; a < 4; a++) {
        try {
          await slot();
          const r = await fetch(`https://api.kite.trade/instruments/historical/${token}/minute?from=${from}+09:15:00&to=${to}+15:30:00`, { headers: H, signal: AbortSignal.timeout(30000) });
          const j = await r.json();
          if (j.status !== "success") throw new Error(j.message);
          fs.writeFileSync(f, zlib.gzipSync(j.data.candles.map((k) => `${String(k[0]).slice(0, 16)},${k.slice(1, 6).join(",")}`).join("\n")));
          ok++; break;
        } catch (e) { if (a === 3) { bad++; console.log(s, e.message); } else await sleep(1500 * (a + 1)); }
      }
      if (i % 250 === 0) console.log(new Date().toISOString().slice(11, 19), `chunk ${ch}: ${i}/${list.length}`);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  console.log(`CHUNK ${ch} DONE ${from}..${to} ok ${ok} failed ${bad}`);
}
console.log("ALL DONE");
