import { ODD_SERIES, isFund } from "../strategy";
import { bandOf } from "../breakout/rules";

/** What the momentum bot needs to know about a stock. */
export type MStock = { token: number; symbol: string; prevClose: number; upperCircuit: number; lowerCircuit: number; tick?: number };

type Deps = {
  instruments(token: string): Promise<{ token: number; symbol: string; name?: string; tickSize?: number }[]>;
  quotes(token: string, symbols: string[]): Promise<Record<string, { upper_circuit_limit?: number; lower_circuit_limit?: number; ohlc: { close: number } }>>;
};

/**
 * The momentum bot's own stock list, built each morning, wider than the breakout list (which needs 20 days of 5-minute
 * history, a fixed 10/20% circuit band and Rs 3 Cr/day average value, and so missed SWIGGY, CROMPTON, new listings, ...):
 *  - ordinary equity (no BE/BZ/SME/T2T series), previous close between minPrice and maxPrice;
 *  - NOT in a 2% or 5% circuit band (they lock at the limit and cannot be exited). F&O stocks have no fixed band: allowed.
 * Liquidity is checked live instead, at entry: the stock must already have traded `minDayValue` today.
 */
export async function momentumList(token: string, d: Deps, o: { minPrice: number; maxPrice: number }): Promise<MStock[]> {
  const inst = (await d.instruments(token)).filter((i) => !ODD_SERIES.test(i.symbol) && !isFund(i.name));
  const q = await d.quotes(token, inst.map((i) => i.symbol));
  const out: MStock[] = [];
  for (const i of inst) {
    const v = q[`NSE:${i.symbol}`];
    const prev = v?.ohlc?.close;
    if (!prev || prev < o.minPrice || prev > o.maxPrice) continue;
    const up = v.upper_circuit_limit ?? 0, down = v.lower_circuit_limit ?? 0;
    if (!(up > prev && down < prev) || ((up - prev) / prev) * 100 > 40) continue; // no sane price limits: suspended / odd listing
    const band = bandOf(up, prev);
    if (band === 2 || band === 5) continue;
    out.push({ token: i.token, symbol: i.symbol, prevClose: prev, upperCircuit: up, lowerCircuit: down, tick: i.tickSize || 0.05 });
  }
  return out;
}
