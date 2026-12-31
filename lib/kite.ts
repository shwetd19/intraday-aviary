import { createHash } from "node:crypto";

const BASE = "https://api.kite.trade";

export const apiKey = () => must("KITE_API_KEY");
const apiSecret = () => must("KITE_API_SECRET");

function must(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env var ${name}`);
  return v;
}

export const loginUrl = () =>
  `https://kite.zerodha.com/connect/login?v=3&api_key=${apiKey()}`;

async function kite<T>(
  path: string,
  accessToken: string | null,
  init: RequestInit = {},
): Promise<T> {
  const headers: Record<string, string> = { "X-Kite-Version": "3" };
  if (accessToken) headers.Authorization = `token ${apiKey()}:${accessToken}`;
  const res = await fetch(BASE + path, {
    ...init,
    headers: { ...headers, ...(init.headers as Record<string, string>) },
    cache: "no-store",
    // A stalled request must not freeze the bot. The instrument list is large, so it gets longer.
    signal: init.signal ?? AbortSignal.timeout(path.startsWith("/instruments/NSE") ? 60_000 : 15_000),
  });
  const text = await res.text();
  if (path.startsWith("/instruments") && !path.startsWith("/instruments/historical")) return text as T; // instrument lists are CSV, historical candles are JSON
  const json = JSON.parse(text);
  if (json.status !== "success") {
    throw new Error(`${path.split("?")[0]} -> ${json.error_type ?? "Error"}: ${json.message ?? text}`);
  }
  return json.data as T;
}

export async function exchangeToken(requestToken: string): Promise<string> {
  const checksum = createHash("sha256")
    .update(apiKey() + requestToken + apiSecret())
    .digest("hex");
  const data = await kite<{ access_token: string }>("/session/token", null, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      api_key: apiKey(),
      request_token: requestToken,
      checksum,
    }),
  });
  return data.access_token;
}

export type Instrument = {
  token: number;
  symbol: string;
  name: string;
  tickSize: number;
};

/** All NSE cash-equity instruments (instrument_type EQ). */
export async function nseEquities(token: string): Promise<Instrument[]> {
  const csv = await kite<string>("/instruments/NSE", token);
  const [head, ...rows] = csv.trim().split("\n");
  const cols = head.split(",");
  const idx = (c: string) => cols.indexOf(c);
  const out: Instrument[] = [];
  for (const row of rows) {
    // Names can contain quoted commas; only the quoted "name" column does.
    const f = row.match(/("([^"]|"")*"|[^,]*)(,|$)/g)!.map((s) =>
      s.replace(/,$/, "").replace(/^"|"$/g, ""),
    );
    if (f[idx("instrument_type")] !== "EQ" || f[idx("segment")] !== "NSE")
      continue;
    out.push({
      token: Number(f[idx("instrument_token")]) || 0,
      symbol: f[idx("tradingsymbol")],
      name: f[idx("name")],
      tickSize: Number(f[idx("tick_size")]) || 0.05,
    });
  }
  return out;
}

type Depth = { quantity: number; price: number; orders: number };
export type Quote = {
  last_price: number;
  volume?: number;
  upper_circuit_limit?: number;
  lower_circuit_limit?: number;
  average_price?: number;
  buy_quantity?: number;
  sell_quantity?: number;
  depth?: { buy: Depth[]; sell: Depth[] };
  ohlc: { close: number };
};

/** Quotes for NSE symbols, batched at 500 (Kite's limit). */
export async function quotes(
  token: string,
  symbols: string[],
): Promise<Record<string, Quote>> {
  const all: Record<string, Quote> = {};
  for (let i = 0; i < symbols.length; i += 500) {
    const qs = symbols
      .slice(i, i + 500)
      .map((s) => `i=${encodeURIComponent("NSE:" + s)}`)
      .join("&");
    Object.assign(all, await kite<Record<string, Quote>>(`/quote?${qs}`, token));
  }
  return all;
}

export type Order = {
  order_id: string;
  tradingsymbol: string;
  exchange: string;
  transaction_type: string;
  status: string;
  tag?: string | null;
  filled_quantity: number;
  quantity: number;
  average_price: number;
  price: number;
  order_timestamp: string;
  status_message?: string | null;
};
export const orders = (token: string) => kite<Order[]>("/orders", token);

export type Holding = {
  tradingsymbol: string;
  quantity: number;
  t1_quantity: number;
  average_price: number;
  last_price: number;
  pnl: number;
  day_change_percentage: number;
};
export const holdings = (token: string) => kite<Holding[]>("/portfolio/holdings", token);

export type Position = {
  tradingsymbol: string;
  product: string;
  quantity: number;
  average_price: number;
  last_price: number;
  pnl: number;
};
export const positions = (token: string) =>
  kite<{ net: Position[] }>("/portfolio/positions", token).then((d) => d.net);

export type Gtt = {
  id: number;
  type: string;
  status: string;
  condition: { tradingsymbol: string; trigger_values: number[] };
};
export const gtts = (token: string) => kite<Gtt[]>("/gtt/triggers", token);

/** OCO sell: first leg = stop-loss (lower trigger), second leg = target (upper trigger). */
export async function placeOcoSell(
  token: string,
  p: { symbol: string; qty: number; last: number; stop: number; stopLimit: number; target: number; targetLimit: number },
): Promise<number> {
  const leg = (price: number) => ({
    exchange: "NSE",
    tradingsymbol: p.symbol,
    transaction_type: "SELL",
    quantity: p.qty,
    order_type: "LIMIT",
    product: "CNC",
    price,
  });
  const data = await kite<{ trigger_id: number }>("/gtt/triggers", token, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      type: "two-leg",
      condition: JSON.stringify({
        exchange: "NSE",
        tradingsymbol: p.symbol,
        trigger_values: [p.stop, p.target],
        last_price: p.last,
      }),
      orders: JSON.stringify([leg(p.stopLimit), leg(p.targetLimit)]),
    }),
  });
  return data.trigger_id;
}

export async function placeBuy(
  token: string,
  p: { symbol: string; qty: number; price: number; product: string },
): Promise<string> {
  const data = await kite<{ order_id: string }>("/orders/regular", token, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      exchange: "NSE",
      tradingsymbol: p.symbol,
      transaction_type: "BUY",
      order_type: "LIMIT",
      price: String(p.price),
      quantity: String(p.qty),
      product: p.product,
      validity: "DAY",
      tag: "autobuy",
    }),
  });
  return data.order_id;
}

const form = (p: Record<string, string | number>) =>
  new URLSearchParams(Object.entries(p).map(([k, v]) => [k, String(v)]));

export async function placeOrder(token: string, p: Record<string, string | number>): Promise<string> {
  const d = await kite<{ order_id: string }>("/orders/regular", token, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form(p),
  });
  return d.order_id;
}

export async function cancelOrder(token: string, id: string): Promise<void> {
  await kite<{ order_id: string }>(`/orders/regular/${id}`, token, { method: "DELETE" });
}

export async function modifyOrder(token: string, id: string, p: Record<string, string | number>): Promise<void> {
  await kite<{ order_id: string }>(`/orders/regular/${id}`, token, {
    method: "PUT",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form(p),
  });
}

/** Free cash/margin right now in the equity segment. */
export async function liveBalance(token: string): Promise<number> {
  const d = await kite<{ equity: { available: { live_balance: number } } }>("/user/margins", token);
  return d.equity.available.live_balance;
}

/** Margin Zerodha will block for an intraday (MIS) BUY of this size. */
export async function orderMargin(token: string, o: { symbol: string; qty: number; price: number; side?: "BUY" | "SELL" }): Promise<{ total: number; leverage: number }> {
  const d = await kite<{ total: number; leverage: number }[]>("/margins/orders", token, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify([{ exchange: "NSE", tradingsymbol: o.symbol, transaction_type: o.side ?? "BUY", variety: "regular", product: "MIS", order_type: "LIMIT", quantity: o.qty, price: o.price }]),
  });
  return { total: d[0].total, leverage: d[0].leverage };
}

/** Intraday (MIS) leverage Zerodha gives on each stock right now (1 = no intraday trading, so no shorting either). Read-only. */
export async function misLeverage(token: string, symbols: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (let i = 0; i < symbols.length; i += 50) {
    const d = await kite<{ tradingsymbol: string; leverage: number }[]>("/margins/orders", token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(symbols.slice(i, i + 50).map((s) => ({ exchange: "NSE", tradingsymbol: s, transaction_type: "SELL", variety: "regular", product: "MIS", order_type: "MARKET", quantity: 10, price: 0, trigger_price: 0 }))),
    });
    for (const x of d) out[x.tradingsymbol] = x.leverage;
    await new Promise((r) => setTimeout(r, 250));
  }
  return out;
}

/** Candles of any interval ("5minute", "day", ...), oldest first: [timestamp, open, high, low, close, volume]. Max 100 days per call for 5minute. */
export async function historical(token: string, instrumentToken: number, interval: string, from: string, to: string): Promise<(string | number)[][]> {
  const qs = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  const d = await kite<{ candles: (string | number)[][] }>(`/instruments/historical/${instrumentToken}/${interval}?${qs}`, token);
  return d.candles ?? [];
}

/** Daily candles (oldest first): [timestamp, open, high, low, close, volume]. */
export async function historicalDaily(token: string, instrumentToken: number, from: string, to: string): Promise<(string | number)[][]> {
  const qs = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  const d = await kite<{ candles: (string | number)[][] }>(`/instruments/historical/${instrumentToken}/day?${qs}`, token);
  return d.candles ?? [];
}
