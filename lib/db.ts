import type { Order } from "./kite";
import type { Persist } from "./trader";

// Where trades are saved. DATABASE_URL (the Postgres container next to the app) wins; otherwise Supabase over HTTPS if configured.
import fs from "node:fs";
import path from "node:path";
const base = () => process.env.SUPABASE_URL?.replace(/\/$/, "");
const key = () => process.env.SUPABASE_SECRET_KEY;
const pgUrl = () => process.env.DATABASE_URL;
export const dbEnabled = () => !!(pgUrl() || (base() && key()));

/** INSERT ... ON CONFLICT statement for one or many rows. Objects/arrays are sent as JSON (jsonb columns). */
export function buildUpsert(table: string, rows: object | object[], onConflict?: string) {
  const list = Array.isArray(rows) ? rows : [rows];
  const cols = Object.keys(list[0]);
  const q = (c: string) => `"${c}"`;
  const vals: unknown[] = [];
  const tuples = list.map((r) => `(${cols.map((c) => { const v = (r as Record<string, unknown>)[c]; vals.push(v !== null && typeof v === "object" ? JSON.stringify(v) : v); return `$${vals.length}`; }).join(",")})`);
  let sql = `insert into public.${q(table)} (${cols.map(q).join(",")}) values ${tuples.join(",")}`;
  if (onConflict) {
    const keys = onConflict.split(",");
    const upd = cols.filter((c) => !keys.includes(c));
    sql += ` on conflict (${keys.map(q).join(",")}) ` + (upd.length ? `do update set ${upd.map((c) => `${q(c)}=excluded.${q(c)}`).join(",")}` : "do nothing");
  }
  return { sql, vals };
}

type PgPool = { query: (sql: string, vals?: unknown[]) => Promise<unknown> };
let pool: Promise<PgPool> | undefined;
function getPool() {
  pool ??= (async () => {
    const { Pool } = await import("pg");
    const p = new Pool({ connectionString: pgUrl(), max: 4, connectionTimeoutMillis: 5000 });
    p.on("error", () => {});
    await p.query(fs.readFileSync(path.join(process.cwd(), "db", "local.sql"), "utf8")); // create the tables if they are missing
    return p;
  })();
  pool.catch(() => { pool = undefined; }); // a failed start (database not up yet) is retried on the next write
  return pool;
}

async function upsert(table: string, rows: object | object[], onConflict?: string) {
  if (pgUrl()) {
    const { sql, vals } = buildUpsert(table, rows, onConflict);
    await (await getPool()).query(sql, vals);
    return;
  }
  const res = await fetch(`${base()}/rest/v1/${table}${onConflict ? `?on_conflict=${onConflict}` : ""}`, {
    method: "POST",
    headers: {
      apikey: key()!,
      "Content-Type": "application/json",
      Prefer: onConflict ? "resolution=merge-duplicates,return=minimal" : "return=minimal",
    },
    body: JSON.stringify(rows),
  });
  if (!res.ok) throw new Error(`${table}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
}

const istIso = (ts: string | undefined) => (ts ? `${ts.replace(" ", "T")}+05:30` : null);

export const persist: Persist | undefined = {
  async event(e) {
    if (!dbEnabled()) return;
    await upsert("events", { at: e.t, event_date: e.date, type: e.type, symbol: e.symbol ?? null, msg: e.msg });
  },
  async trade(t) {
    if (!dbEnabled()) return;
    await upsert("trades", {
      trade_date: t.date, mode: t.live ? "live" : "paper", symbol: t.symbol, qty: t.qty, entry: t.entry, exit: t.exit,
      pnl: t.pnl, fees: t.fees, held_min: t.held, entry_at: t.entryT, exit_at: t.exitT,
      why_buy: t.whyBuy ?? null, why_sell: t.whySell ?? null, exit_reason: t.reason, features: t.feat ?? null,
    }, "mode,symbol,entry_at");
  },
  async orders(date: string, list: Order[]) {
    if (!dbEnabled() || !list.length) return;
    await upsert("orders_log", list.map((o) => ({
      order_id: o.order_id, order_date: date, symbol: o.tradingsymbol, side: o.transaction_type, status: o.status,
      qty: o.quantity, filled: o.filled_quantity, price: o.price, avg_price: o.average_price, tag: o.tag ?? null,
      placed_at: istIso(o.order_timestamp), raw: o,
    })), "order_id");
  },
  async summary(date, mode, pnl, trades, wins, notes) {
    if (!dbEnabled()) return;
    await upsert("daily_summary", { summary_date: date, mode, pnl, trades, wins, notes }, "summary_date,mode");
  },
};

// ---- Lab (paper experiments) -------------------------------------------------------------------
import type { LabPersist } from "./lab";

export const labPersist: LabPersist = {
  async shadowTrade(r) {
    if (!dbEnabled()) return;
    await upsert("shadow_trades", {
      trade_date: r.date, strategy: r.strategy, variant: r.variant, symbol: r.symbol, qty: r.qty, entry: r.entry, exit: r.exit,
      pnl: r.pnl, fees: r.fees, entry_at: r.entryT, exit_at: r.exitT, exit_reason: r.reason, live_entry: r.live,
      features: r.feat ?? null, rvol: r.rvol ?? null,
    }, "strategy,variant,symbol,entry_at");
  },
  async postExit(r) {
    if (!dbEnabled()) return;
    const pct = (x?: number) => (x === undefined ? null : Math.round(((x - r.exitPrice) / r.exitPrice) * 10000) / 100);
    await upsert("post_exit", {
      trade_date: r.date, symbol: r.symbol, exit_at: new Date(r.exitT).toISOString(), exit_price: r.exitPrice, exit_reason: r.reason, pnl: r.pnl,
      best_after_pct: pct(r.hi), worst_after_pct: pct(r.lo), after5_pct: pct(r.p5), after15_pct: pct(r.p15), after30_pct: pct(r.p30), after60_pct: pct(r.p60),
    }, "symbol,exit_at");
  },
};

/** Paper-only strategies (rvol / late) record their trades in shadow_trades. */
export function shadowStrategyPersist(strategy: string): Persist {
  return {
    async event() {},
    async orders() {},
    async summary() {},
    async trade(t) {
      if (!dbEnabled()) return;
      await upsert("shadow_trades", {
        trade_date: t.date, strategy, variant: "paper-run", symbol: t.symbol, qty: t.qty, entry: t.entry, exit: t.exit, pnl: t.pnl, fees: t.fees,
        entry_at: t.entryT, exit_at: t.exitT, exit_reason: t.reason, live_entry: false, features: t.feat ?? null, rvol: null,
      }, "strategy,variant,symbol,entry_at");
    },
  };
}

/** One row per watchlist refresh: our candidates plus the market's top gainers (so we can see what we missed). */
export async function saveSnapshot(r: { at: string; date: string; top: unknown; gainers: unknown }) {
  if (!dbEnabled()) return;
  await upsert("watch_snapshots", { at: r.at, snap_date: r.date, top: r.top, gainers: r.gainers });
}
