/** Approximate Zerodha intraday (MIS) equity charges for one round trip. */
export function fees(buyVal: number, sellVal: number) {
  const brokerage = Math.min(20, buyVal * 0.0003) + Math.min(20, sellVal * 0.0003);
  const stt = sellVal * 0.00025;
  const exch = (buyVal + sellVal) * 0.0000307;
  const sebi = (buyVal + sellVal) * 0.000001;
  const stamp = buyVal * 0.00003;
  return brokerage + stt + exch + sebi + stamp + 0.18 * (brokerage + exch + sebi);
}

