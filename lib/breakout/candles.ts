import { istParts } from "../ist";
import { type Candle, slotOf } from "./rules";

export type Tick = {
  token: number;
  last: number;
  volume: number; // cumulative volume for the day
  atp: number; // average traded price = the day's running VWAP from the exchange
  totBuy: number;
  totSell: number;
  dayOpen?: number; // the day's first traded price (09:15 auction)
  dayHigh: number;
  dayLow: number;
  prevClose: number;
  bid: number;
  ask: number;
};

export type BigTrade = { t: number; qty: number; side: "BUY" | "SELL" | "NEUTRAL"; price: number };
type Series = {
  cur?: Candle & { bucket: number; big: BigTrade[] };
  done: Candle[];
  lastCum?: number; // cumulative volume at the end of the previous candle
  cumNow?: number;
  prevTickCum?: number; // cumulative volume at the previous tick (2.2 trade_qty)
  dayHighAtCandleStart?: number;
  dayLowAtCandleStart?: number;
  lastDayHigh?: number;
  lastDayLow?: number;
  lastPrice?: number;
  // 1.4 average trade size from today's ticks
  sumQty: number; nTrades: number; firstTickMs?: number;
  ready: Closed[];
};
export type Closed = { token: number; candle: Candle; prev: Candle[]; dayHighBefore: number; dayLowBefore: number; big: BigTrade[] };

const BUCKET = 5 * 60_000;

/**
 * 2. Builds 5-minute candles from ticks: OHLC, volume (change in the day's cumulative volume), BUY_VOL / SELL_VOL and
 * big trades. A tick's trade_qty = change in cumulative volume since the previous tick, classed BUY if the last price is at/above
 * the best offer, SELL if at/below the best bid, else NEUTRAL. A BIG trade is trade_qty >= bigMult x the average trade size,
 * measured on today's ticks once `warmupMin` minutes of data exist (Kite gives no historical trade counts).
 * Note: a Kite tick is a ~1-second snapshot, so one "trade" here can be several exchange trades in that second.
 * Candles are bucketed by the server clock and closed by `closeDue()`. The first candle after a mid-candle (re)start is partial.
 */
export class CandleBook {
  private s = new Map<number, Series>();
  private bigMult: number;
  private warmupMs: number;
  constructor(bigMult = 20, warmupMin = 30) { this.bigMult = bigMult; this.warmupMs = warmupMin * 60_000; }

  /** Pre-load completed candles (e.g. today's candles from the historical API after a restart). */
  seed(token: number, candles: Candle[], cumVolume: number) {
    const se = this.get(token);
    se.done = [...candles];
    se.lastCum = cumVolume;
    se.lastDayHigh = Math.max(0, ...candles.map((c) => c.h));
    se.lastDayLow = candles.length ? Math.min(...candles.map((c) => c.l)) : undefined;
    if (candles.length) se.lastPrice = candles[candles.length - 1].c;
  }

  private get(token: number): Series {
    let se = this.s.get(token);
    if (!se) { se = { done: [], ready: [], sumQty: 0, nTrades: 0 }; this.s.set(token, se); }
    return se;
  }

  /** Average trade size so far today, or null while warming up. */
  avgTradeSize(token: number, nowMs: number): number | null {
    const se = this.s.get(token);
    if (!se || se.firstTickMs === undefined || nowMs - se.firstTickMs < this.warmupMs || !se.nTrades) return null;
    return se.sumQty / se.nTrades;
  }

  onTick(t: Tick, nowMs: number): BigTrade | null {
    if (!t.last) return null;
    const se = this.get(t.token);
    const bucket = nowMs - (nowMs % BUCKET);
    if (se.cur && se.cur.bucket !== bucket) this.finish(t.token, se);
    if (!se.cur) {
      const minutes = istParts(new Date(bucket)).minutes;
      const partial = se.lastCum === undefined && !(minutes === 9 * 60 + 15);
      se.dayHighAtCandleStart = se.lastDayHigh ?? (partial ? t.dayHigh : 0);
      se.dayLowAtCandleStart = se.lastDayLow ?? (partial ? t.dayLow : 0);
      se.cur = { bucket, t: bucket, slot: slotOf(minutes), o: t.last, h: t.last, l: t.last, c: t.last, v: 0, partial, bv: 0, sv: 0, bigB: 0, bigS: 0, bigN: 0, big: [] };
      if (se.lastCum === undefined) se.lastCum = minutes === 9 * 60 + 15 ? 0 : t.volume;
    }
    const c = se.cur;
    c.h = Math.max(c.h, t.last); c.l = Math.min(c.l, t.last); c.c = t.last;
    se.cumNow = t.volume;
    c.v = Math.max(0, t.volume - (se.lastCum ?? t.volume));
    // 2.2: classify the volume traded since the previous tick, and detect big trades.
    let big: BigTrade | null = null;
    if (se.firstTickMs === undefined) se.firstTickMs = nowMs;
    if (se.prevTickCum !== undefined && t.volume > se.prevTickCum) {
      const qty = t.volume - se.prevTickCum;
      const side = t.ask > 0 && t.last >= t.ask ? "BUY" : t.bid > 0 && t.last <= t.bid ? "SELL" : "NEUTRAL";
      if (side === "BUY") c.bv! += qty; else if (side === "SELL") c.sv! += qty;
      const avg = this.avgTradeSize(t.token, nowMs);
      if (avg !== null && qty >= this.bigMult * avg) {
        big = { t: nowMs, qty, side, price: t.last };
        c.big.push(big);
        if (side === "BUY") c.bigB!++; else if (side === "SELL") c.bigS!++; else c.bigN!++;
      }
      se.sumQty += qty; se.nTrades++;
    }
    se.prevTickCum = t.volume;
    se.lastDayHigh = Math.max(se.lastDayHigh ?? 0, t.dayHigh || 0, t.last);
    se.lastDayLow = Math.min(se.lastDayLow ?? Infinity, t.dayLow || Infinity, t.last);
    se.lastPrice = t.last;
    return big;
  }

  private finish(token: number, se: Series) {
    const { bucket: _b, big, ...candle } = se.cur!;
    const prev = se.done.slice();
    se.ready.push({
      token, candle, prev, big,
      dayHighBefore: Math.max(se.dayHighAtCandleStart ?? 0, 0, ...prev.map((k) => k.h)),
      dayLowBefore: Math.min(se.dayLowAtCandleStart || Infinity, ...prev.map((k) => k.l)),
    });
    se.done.push(candle);
    if (se.done.length > 120) se.done.shift();
    se.lastCum = se.cumNow ?? se.lastCum;
    se.cur = undefined;
  }

  /**
   * Close every candle whose 5 minutes ended at least `graceMs` ago. A stock with no tick in a whole bucket gets a flat
   * candle at its last price (so "the previous 3 candles" always means the previous 15 minutes).
   */
  closeDue(nowMs: number, graceMs = 1500): Closed[] {
    const out: Closed[] = [];
    const ended = Math.floor((nowMs - graceMs) / BUCKET) * BUCKET - BUCKET; // start of the newest bucket that is over
    for (const [token, se] of this.s) {
      if (se.cur && se.cur.bucket <= ended) this.finish(token, se);
      if (se.ready.length) {
        out.push(...se.ready.filter((r) => r.candle.t <= ended));
        se.ready = se.ready.filter((r) => r.candle.t > ended);
      } else if (!se.cur && se.lastPrice !== undefined && se.done.length && se.done[se.done.length - 1].t < ended) {
        const px = se.lastPrice;
        const flat: Candle = { t: ended, slot: slotOf(istParts(new Date(ended)).minutes), o: px, h: px, l: px, c: px, v: 0, bv: 0, sv: 0, bigB: 0, bigS: 0, bigN: 0 };
        const prev = se.done.slice();
        se.done.push(flat);
        if (se.done.length > 120) se.done.shift();
        out.push({ token, candle: flat, prev, big: [], dayHighBefore: Math.max(se.lastDayHigh ?? 0, 0, ...prev.map((k) => k.h)), dayLowBefore: Math.min(se.lastDayLow ?? Infinity, ...prev.map((k) => k.l)) });
      }
    }
    return out;
  }

  candles(token: number): Candle[] { return this.s.get(token)?.done ?? []; }
  clear() { this.s.clear(); }
}

/**
 * Parse one binary message from the Kite ticker (full mode, NSE equities). Layout per packet (big-endian int32 unless noted):
 * 0 token, 4 LTP, 8 last qty, 12 average traded price, 16 volume, 20 total buy qty, 24 total sell qty, 28 open, 32 high,
 * 36 low, 40 close (previous day), 44 last trade time, 48-60 OI fields, 60 exchange time, 64.. depth: 10 x 12 bytes
 * (qty int32, price int32, orders int16, 2 padding), 5 bids then 5 offers. Prices are in paise (/100).
 */
export function parseTicks(buf: ArrayBuffer): Tick[] {
  const dv = new DataView(buf);
  if (buf.byteLength < 2) return []; // 1-byte heartbeat
  const n = dv.getInt16(0);
  const out: Tick[] = [];
  let off = 2;
  for (let i = 0; i < n && off + 2 <= buf.byteLength; i++) {
    const len = dv.getInt16(off); off += 2;
    if (off + len > buf.byteLength) break;
    if (len === 184 || len === 44) {
      const u = (o: number) => dv.getUint32(off + o);
      const p = (o: number) => dv.getUint32(off + o) / 100;
      const t: Tick = {
        token: u(0), last: p(4), atp: p(12), volume: u(16), totBuy: u(20), totSell: u(24), dayOpen: p(28), dayHigh: p(32), dayLow: p(36), prevClose: p(40), bid: 0, ask: 0,
      };
      if (len === 184) { t.bid = p(64 + 4); t.ask = p(64 + 5 * 12 + 4); }
      out.push(t);
    }
    off += len;
  }
  return out;
}
