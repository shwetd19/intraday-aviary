import * as kite from "./kite";

const num = (k: string, d: number) => (process.env[k] ? Number(process.env[k]) : d);

export const config = () => ({
  dryRun: process.env.DRY_RUN !== "false", // safe by default
  maxPrice: num("MAX_PRICE", 300),
  minPrice: num("MIN_PRICE", 10),
  minChangePct: num("MIN_CHANGE_PCT", 3),
  maxChangePct: num("MAX_CHANGE_PCT", 8),
  circuitBufferPct: num("CIRCUIT_BUFFER_PCT", 1), // skip if within this % of upper price limit
  qty: num("QTY", 1),
  product: process.env.PRODUCT ?? "CNC",
  maxOrders: num("MAX_ORDERS_PER_RUN", 5),
  stopLossPct: num("STOP_LOSS_PCT", 3),
  targetPct: num("TARGET_PCT", 5),
  slippagePct: num("EXIT_SLIPPAGE_PCT", 0.5),
  minTurnover: num("MIN_TURNOVER", 5_000_000), // INR traded so far today
});

export type Candidate = {
  symbol: string;
  name: string;
  price: number;
  prevClose: number;
  changePct: number;
};

export type Result = Candidate & {
  action: "BOUGHT" | "DRY_RUN" | "SKIPPED";
  detail: string;
};

// SME (-SM/-ST), trade-for-trade (-BE/-BZ), bonds/ETF-style series etc.
export const ODD_SERIES = /-(SM|ST|BE|BZ|BT|GB|GS|IL|IT|[A-Z]\d)$/;
/** ETFs are listed as EQ too (AUTOIETF "ICICI PRUDENTIAL NIFTY AUTO ETF", NIFTYBEES "... ETF NIFTY 50 BEES"): not stocks, the bots skip them. */
export const isFund = (name?: string) => !!name && /\bETF\b|BEES/i.test(name);

const roundToTick = (p: number, tick: number) =>
  Math.round(Math.round(p / tick) * tick * 100) / 100;

export async function findCandidates(token: string) {
  const cfg = config();
  const instruments = await kite.nseEquities(token);
  const tickOf = new Map(instruments.map((i) => [i.symbol, i.tickSize]));
  const nameOf = new Map(instruments.map((i) => [i.symbol, i.name]));
  const q = await kite.quotes(token, instruments.map((i) => i.symbol));

  const candidates: Candidate[] = [];
  for (const [key, v] of Object.entries(q)) {
    const prev = v.ohlc?.close;
    const sym = key.replace("NSE:", "");
    if (!prev || !v.last_price || ODD_SERIES.test(sym)) continue;
    if ((v.volume ?? 0) * v.last_price < cfg.minTurnover) continue;
    // Stocks glued to their upper limit have buyers but no sellers: buy orders don't fill.
    if (v.upper_circuit_limit && v.last_price >= v.upper_circuit_limit * (1 - cfg.circuitBufferPct / 100)) continue;
    const changePct = ((v.last_price - prev) / prev) * 100;
    if (
      v.last_price < cfg.maxPrice &&
      v.last_price >= cfg.minPrice &&
      changePct > cfg.minChangePct &&
      changePct <= cfg.maxChangePct
    ) {
      const symbol = key.replace("NSE:", "");
      candidates.push({
        symbol,
        name: nameOf.get(symbol) ?? "",
        price: v.last_price,
        prevClose: prev,
        changePct: Math.round(changePct * 100) / 100,
      });
    }
  }
  candidates.sort((a, b) => b.changePct - a.changePct);

  return { candidates, tickOf, scanned: Object.keys(q).length };
}

export async function scan(token: string) {
  const cfg = config();
  const { candidates, tickOf, scanned } = await findCandidates(token);

  // Don't buy what we already hold or already ordered today.
  const [todays, held] = await Promise.all([kite.orders(token), kite.holdings(token)]);
  const already = new Set([
    ...todays
      .filter((o) => o.transaction_type === "BUY" && o.status !== "REJECTED" && o.status !== "CANCELLED")
      .map((o) => o.tradingsymbol),
    ...held.filter((h) => h.quantity + h.t1_quantity > 0).map((h) => h.tradingsymbol),
  ]);

  const results: Result[] = [];
  let placed = 0;
  for (const c of candidates) {
    if (already.has(c.symbol)) {
      results.push({ ...c, action: "SKIPPED", detail: "already held / ordered today" });
    } else if (placed >= cfg.maxOrders) {
      results.push({ ...c, action: "SKIPPED", detail: `over MAX_ORDERS_PER_RUN (${cfg.maxOrders})` });
    } else if (cfg.dryRun) {
      placed++;
      results.push({ ...c, action: "DRY_RUN", detail: `would BUY ${cfg.qty} @ LIMIT ${c.price}` });
    } else {
      placed++;
      try {
        const price = roundToTick(c.price, tickOf.get(c.symbol) ?? 0.05);
        const id = await kite.placeBuy(token, { symbol: c.symbol, qty: cfg.qty, price, product: cfg.product });
        results.push({ ...c, action: "BOUGHT", detail: `order ${id} @ ${price}` });
      } catch (e) {
        results.push({ ...c, action: "SKIPPED", detail: `order failed: ${(e as Error).message}` });
      }
    }
  }
  return { config: cfg, scanned, matched: candidates.length, results };
}

const tick = (p: number) => Math.round(Math.round(p / 0.05) * 0.05 * 100) / 100;

export type ExitResult = { symbol: string; qty: number; avg: number; action: string; detail: string };

/** For today's filled autobuy orders without an active GTT, place stop-loss + target (OCO). */
export async function placeExits(token: string): Promise<{ config: ReturnType<typeof config>; results: ExitResult[] }> {
  const cfg = config();
  const [todays, triggers] = await Promise.all([kite.orders(token), kite.gtts(token)]);
  const active = new Set(triggers.filter((g) => g.status === "active").map((g) => g.condition.tradingsymbol));

  const fills = new Map<string, { qty: number; cost: number }>();
  for (const o of todays) {
    if (o.tag !== "autobuy" || o.transaction_type !== "BUY" || o.filled_quantity <= 0) continue;
    const f = fills.get(o.tradingsymbol) ?? { qty: 0, cost: 0 };
    f.qty += o.filled_quantity;
    f.cost += o.filled_quantity * o.average_price;
    fills.set(o.tradingsymbol, f);
  }

  const symbols = [...fills.keys()];
  const results: ExitResult[] = [];
  if (!symbols.length) return { config: cfg, results };
  const q = await kite.quotes(token, symbols);

  for (const symbol of symbols) {
    const { qty, cost } = fills.get(symbol)!;
    const avg = cost / qty;
    const base = { symbol, qty, avg: Math.round(avg * 100) / 100 };
    if (active.has(symbol)) { results.push({ ...base, action: "SKIPPED", detail: "exit already active" }); continue; }
    if (cfg.product !== "CNC") { results.push({ ...base, action: "SKIPPED", detail: "GTT exits need PRODUCT=CNC" }); continue; }
    const stop = tick(avg * (1 - cfg.stopLossPct / 100));
    const target = tick(avg * (1 + cfg.targetPct / 100));
    const stopLimit = tick(stop * (1 - cfg.slippagePct / 100));
    const targetLimit = tick(target * (1 - cfg.slippagePct / 100));
    const last = q[`NSE:${symbol}`]?.last_price ?? avg;
    const desc = `stop ${stop} / target ${target}`;
    if (cfg.dryRun) { results.push({ ...base, action: "DRY_RUN", detail: `would place ${desc}` }); continue; }
    try {
      const id = await kite.placeOcoSell(token, { symbol, qty, last, stop, stopLimit, target, targetLimit });
      results.push({ ...base, action: "EXIT_SET", detail: `GTT ${id}: ${desc}` });
    } catch (e) {
      results.push({ ...base, action: "FAILED", detail: (e as Error).message });
    }
  }
  return { config: cfg, results };
}

/** Set stop-loss + target for one existing holding, based on its average buy price. */
export async function placeExitForHolding(token: string, symbol: string): Promise<ExitResult> {
  const cfg = config();
  const [held, pos, triggers] = await Promise.all([kite.holdings(token), kite.positions(token), kite.gtts(token)]);
  // Today's delivery (CNC) buys live in Positions until the next day, then move to Holdings.
  const hh = held.find((x) => x.tradingsymbol === symbol && x.quantity + x.t1_quantity > 0);
  const pp = pos.find((x) => x.tradingsymbol === symbol && x.product === "CNC" && x.quantity > 0);
  const h = hh
    ? { qty: hh.quantity + hh.t1_quantity, average_price: hh.average_price, last_price: hh.last_price }
    : pp
      ? { qty: pp.quantity, average_price: pp.average_price, last_price: pp.last_price }
      : null;
  if (!h) return { symbol, qty: 0, avg: 0, action: "FAILED", detail: "not in holdings or today's CNC positions" };
  const qty = h.qty;
  const avg = h.average_price;
  const base = { symbol, qty, avg };
  if (triggers.some((g) => g.status === "active" && g.condition.tradingsymbol === symbol))
    return { ...base, action: "SKIPPED", detail: "exit already active" };
  const stop = tick(avg * (1 - cfg.stopLossPct / 100));
  const target = tick(avg * (1 + cfg.targetPct / 100));
  const desc = `stop ${stop} / target ${target}`;
  if (cfg.dryRun) return { ...base, action: "DRY_RUN", detail: `would place ${desc}` };
  const last = h.last_price || avg;
  if (last <= stop || last >= target)
    return { ...base, action: "FAILED", detail: `price ${last} already outside ${desc}; set it manually` };
  try {
    const id = await kite.placeOcoSell(token, {
      symbol, qty, last, stop, target,
      stopLimit: tick(stop * (1 - cfg.slippagePct / 100)),
      targetLimit: tick(target * (1 - cfg.slippagePct / 100)),
    });
    return { ...base, action: "EXIT_SET", detail: `GTT ${id}: ${desc}` };
  } catch (e) {
    return { ...base, action: "FAILED", detail: (e as Error).message };
  }
}
