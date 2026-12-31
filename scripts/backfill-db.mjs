// Copies the trades already saved in data/ (trader-DATE.json, shadow/<bot>/trader-DATE.json) into the Postgres database. Safe to re-run.
//   docker compose exec app node scripts/backfill-db.mjs
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const DATA = process.env.DATA_DIR ?? "data";
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
await pool.query(fs.readFileSync(path.join("db", "local.sql"), "utf8"));
const files = [];
for (const f of fs.readdirSync(DATA)) if (/^trader-\d{4}-\d\d-\d\d\.json$/.test(f)) files.push({ f: path.join(DATA, f), bot: null, date: f.slice(7, 17) });
const sh = path.join(DATA, "shadow");
if (fs.existsSync(sh)) for (const b of fs.readdirSync(sh)) for (const f of fs.readdirSync(path.join(sh, b))) if (/^trader-\d{4}-\d\d-\d\d\.json$/.test(f)) files.push({ f: path.join(sh, b, f), bot: b, date: f.slice(7, 17) });
let n = 0;
for (const { f, bot, date } of files) {
  for (const t of JSON.parse(fs.readFileSync(f, "utf8")).trades ?? []) {
    if (bot === null) {
      await pool.query(`insert into public.trades (trade_date,mode,symbol,qty,entry,exit,pnl,fees,held_min,entry_at,exit_at,why_buy,why_sell,exit_reason) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) on conflict (mode,symbol,entry_at) do nothing`,
        [date, t.live ? "live" : "paper", t.symbol, t.qty, t.entry, t.exit, t.pnl, t.fees, t.held ?? null, t.entryT, t.exitT, t.whyBuy ?? null, t.whySell ?? null, t.reason]);
    } else {
      await pool.query(`insert into public.shadow_trades (trade_date,strategy,variant,symbol,qty,entry,exit,pnl,fees,entry_at,exit_at,exit_reason,live_entry) values ($1,$2,'paper-run',$3,$4,$5,$6,$7,$8,$9,$10,$11,false) on conflict (strategy,variant,symbol,entry_at) do nothing`,
        [date, bot, t.symbol, t.qty, t.entry, t.exit, t.pnl, t.fees, t.entryT, t.exitT, t.reason]);
    }
    n++;
  }
}
console.log(`read ${n} trades from ${files.length} files`);
const r = await pool.query(`select 'trades' t, count(*) from public.trades union all select 'shadow_trades', count(*) from public.shadow_trades`);
console.table(r.rows);
await pool.end();
