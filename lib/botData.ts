import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { istParts } from "./ist";
import { fees } from "./fees";
import { dataDir, loadToken } from "./tokenStore";
import { VARIANTS } from "./momentum/variants";
import { readAll, readSetting, type EffectiveSetting } from "./momentum/botControl";
import { readControl } from "./trader";

/** Everything the website shows about the bots, read from the files the bots write. Read-only. */

export const BREAKOUT = "breakout";
const r2 = (x: number) => Math.round(x * 100) / 100;
const readJson = <T,>(f: string): T | null => { try { return JSON.parse(readFileSync(f, "utf8")) as T; } catch { return null; } };
const readLines = <T,>(f: string, last: number): T[] => {
  try { return readFileSync(f, "utf8").trim().split("\n").filter(Boolean).slice(-last).map((l) => JSON.parse(l) as T); } catch { return []; }
};
const dirOf = (name: string) => (name === BREAKOUT ? dataDir() : path.join(dataDir(), "shadow", name));

export type TradeRow = {
  symbol: string; side: "long" | "short"; live: boolean; qty: number; entry: number; exit: number; pnl: number; fees: number; held: number; pct: number;
  reason: string; whyBuy?: string; entryT: string; exitT: string;
};
export type PosRow = {
  symbol: string; side: "long" | "short"; live: boolean; state: string; qty: number; entry: number; last: number; stop: number; best?: number;
  openPnl: number; pct: number; since?: string; why?: string;
};
export type DayRow = { date: string; trades: number; wins: number; net: number; live: number; paper: number };
export type Split = { trades: number; wins: number; closed: number; open: number; net: number; fees: number };
export type EventRow = { t: string; type: string; msg: string; symbol?: string };

type RawTrade = { symbol: string; side?: string; live?: boolean; qty: number; entry: number; exit: number; pnl: number; fees: number; held: number; reason: string; whyBuy?: string; entryT: string; exitT: string };
type RawPos = { symbol: string; side?: string; live?: boolean; state?: string; qty: number; entry: number; last?: number; stop: number; best?: number; fillT?: number; entryT?: number; why?: string; whyBuy?: string };
type RawState = { trades?: RawTrade[]; positions?: RawPos[]; snapshot?: { last?: Record<string, number> }; stopped?: string | string[]; liveStopped?: string; liveSwitched?: boolean; halted?: Record<string, string> };

const tradeRow = (t: RawTrade): TradeRow => {
  const short = t.side === "short";
  return { symbol: t.symbol, side: short ? "short" : "long", live: !!t.live, qty: t.qty, entry: t.entry, exit: t.exit, pnl: t.pnl, fees: t.fees, held: t.held, reason: t.reason, whyBuy: t.whyBuy, entryT: t.entryT, exitT: t.exitT,
    pct: r2((((short ? t.entry - t.exit : t.exit - t.entry) / t.entry) * 100)) };
};
const posRow = (p: RawPos, snapLast?: Record<string, number>): PosRow => {
  const short = p.side === "short", last = p.last ?? snapLast?.[p.symbol] ?? p.entry;
  const buyV = short ? last * p.qty : p.entry * p.qty, sellV = short ? p.entry * p.qty : last * p.qty;
  const since = p.fillT ?? p.entryT;
  return { symbol: p.symbol, side: short ? "short" : "long", live: !!p.live, state: p.state ?? "open", qty: p.qty, entry: p.entry, last, stop: p.stop, best: p.best,
    openPnl: r2(sellV - buyV - fees(buyV, sellV)), pct: r2((((short ? p.entry - last : last - p.entry) / p.entry) * 100)), since: since ? new Date(since).toISOString() : undefined, why: p.why ?? p.whyBuy };
};

function dayState(name: string, date: string): RawState | null {
  return readJson<RawState>(path.join(dirOf(name), `trader-${date}.json`));
}

function split(trades: TradeRow[], positions: PosRow[], live: boolean): Split {
  const t = trades.filter((x) => x.live === live), p = positions.filter((x) => x.live === live);
  const closed = r2(t.reduce((a, x) => a + x.pnl, 0)), open = r2(p.reduce((a, x) => a + x.openPnl, 0));
  return { trades: t.length, wins: t.filter((x) => x.pnl > 0).length, closed, open, net: r2(closed + open), fees: r2(t.reduce((a, x) => a + x.fees, 0)) };
}

/** Running total after each closed trade (oldest first): the line the charts draw. */
export function curve(trades: TradeRow[]): { t: string; v: number; symbol: string }[] {
  let v = 0;
  return trades.slice().sort((a, b) => a.exitT.localeCompare(b.exitT)).map((x) => ({ t: x.exitT, v: (v = r2(v + x.pnl)), symbol: x.symbol }));
}

export function history(name: string): DayRow[] {
  const dir = dirOf(name);
  let files: string[] = [];
  try { files = readdirSync(dir).filter((f) => /^trader-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort(); } catch { /* no data yet */ }
  return files.map((f) => {
    const tr = (readJson<RawState>(path.join(dir, f))?.trades ?? []);
    const live = r2(tr.filter((t) => t.live).reduce((a, t) => a + t.pnl, 0)), paper = r2(tr.filter((t) => !t.live).reduce((a, t) => a + t.pnl, 0));
    return { date: f.slice(7, 17), trades: tr.length, wins: tr.filter((t) => t.pnl > 0).length, net: r2(live + paper), live, paper };
  }).filter((d) => d.trades > 0);
}

export type BotMeta = { name: string; title: string; about: string; kind: "momentum" | "breakout"; rules: string[]; maxPositions?: number; leverage?: number };

function rulesOf(cfgFn: () => ReturnType<typeof VARIANTS[number]["cfg"]>): string[] {
  const c = cfgFn();
  if (c.gapMinPct > 0) return [`Looks once at ${hm(c.gapAt)} for stocks that opened ${c.gapMinPct}%+ above yesterday's close and are already falling`, "Shorts up to " + c.maxPositions + " of them (most traded first)", `Buys back ${c.stopPct}% above the low (${c.tightTrailPct}% once ${c.tightAfterPct}% in profit)`, `Everything closed at ${hm(c.squareOff)}`];
  const out: string[] = [];
  out.push(`${c.longs ? "Buys" : ""}${c.longs && c.shorts ? " and " : ""}${c.shorts ? "shorts" : ""} stocks already ${c.longMinChg}%+ ${c.longs ? "up" : ""}${c.longs && c.shorts ? " / " : ""}${c.shorts ? `${c.shortMinDrop}%+ down` : ""} on the day`);
  out.push(`Price within ${c.nearExtremePct}% of the day's high${c.shorts ? " (low for shorts)" : ""}${c.rise5Pct ? `, and another ${c.rise5Pct}%+ in the last 5 minutes` : ""}`);
  out.push(c.bookRatio > 0 ? `Order book at least ${c.bookRatio}x on our side; last-minute trades ${c.flowRatio}x on our side` : "No order-book or buy/sell-flow check");
  out.push(`At least ₹${(c.minFlowValue / 1e5).toFixed(0)} lakh traded in the last minute, ₹${(c.minDayValue / 1e7).toFixed(0)} Cr today`);
  out.push(`Entries ${hm(c.entryFrom)}–${hm(c.entryTo)}, up to ${c.maxPositions} open at once, same stock up to ${c.maxEntriesPerStock} time${c.maxEntriesPerStock > 1 ? "s" : ""} a day`);
  out.push(`Stop ${c.stopPct}% from the entry, then follows ${c.trailPct}% behind the best price${c.tightAfterPct ? ` (${c.tightTrailPct}% once ${c.tightAfterPct}% in profit)` : ""}`);
  out.push(`Everything closed at ${hm(c.squareOff)}`);
  return out;
}
const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export const metas = (): BotMeta[] => [
  ...VARIANTS.map((v) => ({ name: v.name, title: v.title, about: v.about, kind: "momentum" as const, rules: rulesOf(v.cfg), maxPositions: v.cfg().maxPositions, leverage: v.cfg().leverage })),
  { name: BREAKOUT, title: "Falcon (5-minute volume breakout)", kind: "breakout" as const,
    about: "Waits for a 5-minute candle that closes above the day's high (below the low for shorts) on several times the normal volume, then enters with a limit order and a stop under the candle. Runs on its own controls: switch paper / live and pause below. Its money comes from the server's TRADER_CAPITAL setting.",
    rules: ["5-minute candle closes beyond the day's high / low on heavy volume", "Stop just beyond the candle; target at 2R, half closed at 1R-2R", "Limit orders only; unfilled entries cancelled after 2 minutes"] },
];

export function metaOf(name: string) { return metas().find((m) => m.name === name) ?? null; }

export type Overview = ReturnType<typeof overview>;

/** One card per bot for the dashboard. */
export function overview(date = istParts(new Date()).date) {
  const settings = readAll(dataDir());
  const ctl = readControl(dataDir());
  const bots = metas().map((m) => {
    const st = dayState(m.name, date);
    const trades = (st?.trades ?? []).map(tradeRow);
    const positions = (st?.positions ?? []).map((p) => posRow(p, st?.snapshot?.last));
    const setting: EffectiveSetting | { mode: string; budget: number; maxLoss: number; liveExpired: boolean; paused?: boolean } =
      m.kind === "breakout"
        ? { mode: ctl.mode, budget: Number(process.env.TRADER_CAPITAL) || 0, maxLoss: 0, liveExpired: false, paused: ctl.paused }
        : readSetting(dataDir(), m.name, date, settings);
    const days = history(m.name);
    const halted = (typeof st?.liveStopped === "string" && !st.liveSwitched && st.liveStopped) || (Array.isArray(st?.stopped) ? "" : typeof st?.stopped === "string" ? st.stopped : "") || "";
    return {
      name: m.name, title: m.title, kind: m.kind, setting, halted,
      paper: split(trades, positions, false), live: split(trades, positions, true),
      positions: positions.length, spark: curve(trades).map((x) => x.v), curve: curve(trades).map((x) => ({ t: Date.parse(x.t), v: x.v })),
      openList: positions.map((p) => ({ ...p, bot: m.name, botTitle: m.title })), tradeList: trades.map((t) => ({ ...t, bot: m.name, botTitle: m.title })),
      days: days.slice(-14), total: { days: days.length, trades: days.reduce((a, d) => a + d.trades, 0), net: r2(days.reduce((a, d) => a + d.net, 0)), live: r2(days.reduce((a, d) => a + d.live, 0)) },
    };
  });
  const sum = (f: (b: (typeof bots)[number]) => number) => r2(bots.reduce((a, b) => a + f(b), 0));
  const recent = bots.flatMap((b) => b.tradeList).sort((x, y) => y.exitT.localeCompare(x.exitT)).slice(0, 40);
  const open = bots.flatMap((b) => b.openList).sort((x, y) => (y.since ?? "").localeCompare(x.since ?? ""));
  const feed = (globalThis as unknown as { __feed?: { at: number; n: number } }).__feed;
  const now = Date.now(), p = istParts(new Date(now));
  return {
    date, now: new Date(now).toISOString(), weekday: p.weekday, marketOpen: !["Sat", "Sun"].includes(p.weekday) && p.minutes >= 9 * 60 + 15 && p.minutes < 15 * 60 + 30,
    tokenSaved: !!loadToken(), feedAgeSec: feed ? Math.round((now - feed.at) / 1000) : null,
    totals: { live: sum((b) => b.live.net), paper: sum((b) => b.paper.net), liveTrades: sum((b) => b.live.trades), paperTrades: sum((b) => b.paper.trades), open: sum((b) => b.positions), liveBudget: sum((b) => (b.setting.mode === "live" ? b.setting.budget : 0)), liveBots: bots.filter((b) => b.setting.mode === "live").length },
    recent, open,
    bots: bots.map(({ tradeList: _t, openList: _o, ...b }) => b),
  };
}

export type Detail = NonNullable<ReturnType<typeof detail>>;

/** Everything on one bot's page, for one day. */
export function detail(name: string, date = istParts(new Date()).date) {
  const m = metaOf(name);
  if (!m) return null;
  const st = dayState(name, date);
  const trades = (st?.trades ?? []).map(tradeRow);
  const positions = (st?.positions ?? []).map((p) => posRow(p, st?.snapshot?.last));
  const ctl = readControl(dataDir());
  const setting = m.kind === "breakout"
    ? { mode: ctl.mode, budget: Number(process.env.TRADER_CAPITAL) || 0, maxLoss: 0, liveExpired: false, paused: ctl.paused }
    : readSetting(dataDir(), name, istParts(new Date()).date);
  const d = dirOf(name);
  const events = readLines<EventRow>(path.join(d, `activity-${date}.jsonl`), 400).reverse().slice(0, 120);
  const signals = readLines<Record<string, unknown>>(path.join(d, `signals-${date}.jsonl`), 3000);
  const misses = signals.filter((s) => s.kind === "miss").slice(-40).reverse().map((s) => ({ symbol: String(s.symbol), side: String(s.side), at: String(s.at), failed: (s.failed as string[]) ?? [] }));
  const skips = signals.filter((s) => s.kind === "skip").length;
  const halted = (typeof st?.liveStopped === "string" && !st.liveSwitched && st.liveStopped) || (typeof st?.stopped === "string" ? st.stopped : "") || "";
  const days = history(name);
  const best = trades.length ? trades.reduce((a, b) => (b.pnl > a.pnl ? b : a)) : null;
  const worst = trades.length ? trades.reduce((a, b) => (b.pnl < a.pnl ? b : a)) : null;
  const wins = trades.filter((t) => t.pnl > 0);
  return {
    meta: m, date, setting, halted, today: date === istParts(new Date()).date, todayDate: istParts(new Date()).date,
    paper: split(trades, positions, false), live: split(trades, positions, true),
    trades: trades.slice().reverse(), positions, events, misses, missCount: signals.filter((s) => s.kind === "miss").length, skipCount: skips,
    curve: curve(trades), days, dates: days.map((x) => x.date),
    stats: {
      winRate: trades.length ? Math.round((wins.length / trades.length) * 100) : null,
      avgWin: wins.length ? r2(wins.reduce((a, t) => a + t.pnl, 0) / wins.length) : null,
      avgLoss: trades.length > wins.length ? r2(trades.filter((t) => t.pnl <= 0).reduce((a, t) => a + t.pnl, 0) / (trades.length - wins.length)) : null,
      best: best && { symbol: best.symbol, pnl: best.pnl }, worst: worst && { symbol: worst.symbol, pnl: worst.pnl },
      avgHeld: trades.length ? Math.round(trades.reduce((a, t) => a + t.held, 0) / trades.length) : null,
      fees: r2(trades.reduce((a, t) => a + t.fees, 0)),
    },
    total: { days: days.length, trades: days.reduce((a, x) => a + x.trades, 0), net: r2(days.reduce((a, x) => a + x.net, 0)), wins: days.reduce((a, x) => a + x.wins, 0), greenDays: days.filter((x) => x.net > 0).length },
    hasData: existsSync(path.join(d, `trader-${date}.json`)),
  };
}
