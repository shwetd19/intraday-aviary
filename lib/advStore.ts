import { AdvCache } from "./rvol";
import { getScan } from "./scanCache";
import * as kite from "./kite";
import { istParts } from "./ist";
import { dataDir, loadToken } from "./tokenStore";

const g = globalThis as unknown as { __adv?: AdvCache };

const fmt = (d: Date, end: boolean) => `${istParts(d).date} ${end ? "23:59:59" : "00:00:00"}`;

/** Average daily volume over the last 14 completed sessions (from Zerodha's daily candles). */
async function fetchAdv(symbol: string): Promise<number | null> {
  const token = loadToken();
  const tok = getScan()?.tokens.get(symbol);
  if (!token || !tok) return null;
  const now = new Date();
  const candles = await kite.historicalDaily(token, tok, fmt(new Date(now.getTime() - 40 * 86400_000), false), fmt(new Date(now.getTime() - 86400_000), true));
  const vols = candles.map((c) => Number(c[5])).filter((v) => v > 0).slice(-14);
  if (vols.length < 5) return null;
  return vols.reduce((a, b) => a + b, 0) / vols.length;
}

export function getAdv(): AdvCache {
  if (!g.__adv) g.__adv = new AdvCache(dataDir(), istParts(new Date()).date, fetchAdv);
  return g.__adv;
}
