import { Basket } from "./basket";
import { getAdv } from "./advStore";
import { rvolOf } from "./rvol";
import { istParts } from "./ist";
import { dataDir } from "./tokenStore";
import { tcfg } from "./trader";

const g = globalThis as unknown as { __basket?: { date: string; b: Basket } };

/** The paper basket test for today (null when the paper lab is switched off). */
export function getBasket(): Basket | null {
  if (process.env.TRADER_LAB === "false") return null;
  const date = istParts(new Date()).date;
  if (!g.__basket || g.__basket.date !== date) {
    const adv = getAdv();
    g.__basket = { date, b: new Basket(dataDir(), date, (s, vol, mins) => rvolOf(vol, adv.get(s), mins), tcfg().minTurnover / 1e7) };
  }
  return g.__basket.b;
}
