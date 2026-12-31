import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { istParts } from "../ist";

/**
 * Per-bot settings that the operator changes from the website (never from env):
 *  - mode: "off" (no NEW trades; open trades are still managed to their exit), "paper" (simulated), "live" (real orders)
 *  - budget: Rs of own cash this bot may use today (it trades budget x the broker's intraday leverage)
 *  - maxLoss: live only. Once the day's real loss (closed + open) reaches this many Rs the bot sells everything real, and a minute later
 *    (nothing real left) is switched to paper with the same budget
 *  - liveDay: the date live was switched on. LIVE ONLY LASTS THAT ONE DAY: tomorrow the bot is back on paper until you switch it on again.
 * One small JSON file, rewritten atomically; every engine re-reads it about once a second.
 */
export type BotMode = "off" | "paper" | "live";
export type BotSetting = { mode: BotMode; budget: number; maxLoss: number; liveDay?: string; flattenAt?: number; updatedAt?: number };
export type EffectiveSetting = BotSetting & { liveExpired: boolean };

export const PAPER_BUDGET = 10_000; // what the paper bots have always used (Rs 10,000 x 5)
export const MAX_BUDGET = 200_000;
export const DEFAULT_LOSS_LIMIT = 100;

const file = (dir: string) => path.join(dir, "bots.json");
const defaults = (): BotSetting => ({ mode: "paper", budget: Number(process.env.MOM_CAPITAL) || PAPER_BUDGET, maxLoss: 0 });

export function readAll(dir: string): Record<string, BotSetting> {
  try { return JSON.parse(readFileSync(file(dir), "utf8")); } catch { return {}; }
}

/** The setting that applies right now: "live" counts only if it was switched on today. */
export function readSetting(dir: string, name: string, today: string = istParts(new Date()).date, all: Record<string, BotSetting> = readAll(dir)): EffectiveSetting {
  const s: BotSetting = { ...defaults(), ...(all[name] ?? {}) };
  const liveExpired = s.mode === "live" && s.liveDay !== today;
  return { ...s, mode: liveExpired ? "paper" : s.mode, liveExpired };
}

export type Patch = { mode?: unknown; budget?: unknown; maxLoss?: unknown; flatten?: unknown };

/** Validate and save a change. Returns the new setting, or an error message for the user. */
export function writeSetting(dir: string, name: string, patch: Patch, now = new Date()): { ok: true; setting: EffectiveSetting } | { ok: false; error: string } {
  const today = istParts(now).date;
  const all = readAll(dir);
  const cur: BotSetting = { ...defaults(), ...(all[name] ?? {}) };
  const next: BotSetting = { ...cur };
  if (patch.budget !== undefined) {
    const b = Math.round(Number(patch.budget));
    if (!Number.isFinite(b) || b < 0 || b > MAX_BUDGET) return { ok: false, error: `Budget must be between ₹0 and ₹${MAX_BUDGET.toLocaleString("en-IN")}` };
    next.budget = b;
  }
  if (patch.maxLoss !== undefined) {
    const m = Math.round(Number(patch.maxLoss));
    if (!Number.isFinite(m) || m < 0 || m > MAX_BUDGET) return { ok: false, error: "Loss limit must be a rupee amount, 0 or more" };
    next.maxLoss = m;
  }
  if (patch.mode !== undefined) {
    if (patch.mode !== "off" && patch.mode !== "paper" && patch.mode !== "live") return { ok: false, error: "Mode must be off, paper or live" };
    next.mode = patch.mode;
    if (patch.mode === "live") next.liveDay = today;
  }
  if (next.mode === "live") {
    if (next.budget < 500) return { ok: false, error: "Live needs a budget of at least ₹500 for the day" };
    // A live bot always has a loss limit (default Rs 100). At the limit it sells everything real and carries on as paper.
    if (!(next.maxLoss > 0)) next.maxLoss = DEFAULT_LOSS_LIMIT;
  }
  if (patch.flatten === true) next.flattenAt = now.getTime();
  next.updatedAt = now.getTime();
  all[name] = next;
  mkdirSync(dir, { recursive: true });
  const tmp = `${file(dir)}.tmp`;
  writeFileSync(tmp, JSON.stringify(all, null, 1));
  renameSync(tmp, file(dir));
  return { ok: true, setting: readSetting(dir, name, today, all) };
}

/** Everything off: the emergency button. Does not touch budgets. */
export function stopAll(dir: string, names: string[], now = new Date()) {
  for (const n of names) writeSetting(dir, n, { mode: "paper", flatten: true }, now);
}
