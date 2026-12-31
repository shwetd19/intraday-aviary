import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Order, Quote } from "../lib/kite";
import type { Deps, State } from "../lib/trader";

/** A deliberately unreliable broker: it can reject, time out AFTER accepting an order, and partially fill. Nothing here is real. */
export class FakeBroker {
  orders: Order[] = [];
  calls = { place: 0, modify: 0, cancel: 0 };
  modifyError?: string; // the message a failing modify throws (default: IP not allowed)
  log: { op: string; args: unknown }[] = [];
  positions: { tradingsymbol: string; product: string; quantity: number }[] = [];
  private fail: Record<string, ("throw" | "accept-then-throw")[]> = {};
  private seq = 1000;
  now: () => Date;
  constructor(now: () => Date) { this.now = now; }

  /** Make the next call of `op` fail. "accept-then-throw" = the broker takes the order but the reply is lost (timeout). */
  failNext(op: "place" | "modify" | "cancel", how: "throw" | "accept-then-throw" = "throw", times = 1) {
    for (let i = 0; i < times; i++) (this.fail[op] ??= []).push(how);
  }
  private istStamp() { return new Date(this.now().getTime() + 5.5 * 3600e3).toISOString().slice(0, 19).replace("T", " "); }

  place = async (_t: string, p: Record<string, string | number>): Promise<string> => {
    this.calls.place++; this.log.push({ op: "place", args: p });
    const how = this.fail.place?.shift();
    if (how === "throw") throw new Error("simulated: connection refused");
    const id = String(++this.seq);
    const o = { order_id: id, tradingsymbol: String(p.tradingsymbol), exchange: "NSE", transaction_type: String(p.transaction_type), status: p.order_type === "SL" ? "TRIGGER PENDING" : "OPEN", tag: String(p.tag ?? ""), filled_quantity: 0, quantity: Number(p.quantity), average_price: 0, price: Number(p.price ?? 0), order_timestamp: this.istStamp(), order_type: String(p.order_type) } as Order & { order_type: string };
    this.orders.push(o);
    if (how === "accept-then-throw") throw new Error("simulated: request timed out");
    return id;
  };
  modify = async (_t: string, id: string, p: Record<string, string | number>) => {
    this.calls.modify++; this.log.push({ op: "modify", args: { id, ...p } });
    if (this.fail.modify?.shift()) throw new Error(this.modifyError ?? "simulated: IP not allowed");
    const o = this.orders.find((x) => x.order_id === id) as (Order & { order_type?: string }) | undefined;
    if (!o) throw new Error("simulated: order not found");
    if (p.order_type) { o.order_type = String(p.order_type); if (p.order_type === "LIMIT") o.status = "OPEN"; }
    if (p.price !== undefined) o.price = Number(p.price);
  };
  cancel = async (_t: string, id: string) => {
    this.calls.cancel++; this.log.push({ op: "cancel", args: { id } });
    if (this.fail.cancel?.shift()) throw new Error("simulated: cancel failed");
    const o = this.orders.find((x) => x.order_id === id);
    if (o && o.status !== "COMPLETE") o.status = "CANCELLED";
  };
  fill(id: string, qty: number, avg: number, done = true) {
    const o = this.orders.find((x) => x.order_id === id)!;
    o.filled_quantity = qty; o.average_price = avg; o.status = done ? "COMPLETE" : "OPEN";
  }
  add(o: Partial<Order> & { order_id: string; tradingsymbol: string; transaction_type: string; status: string }) {
    this.orders.push({ exchange: "NSE", tag: "atrader", filled_quantity: 0, quantity: 0, average_price: 0, price: 0, order_timestamp: this.istStamp(), ...o } as Order);
  }
}

export const depth = (bid: number, ask: number, bq = 1000, aq = 1000) => ({
  buy: Array.from({ length: 5 }, (_, i) => ({ price: +(bid - i * 0.05).toFixed(2), quantity: bq, orders: 1 })),
  sell: Array.from({ length: 5 }, (_, i) => ({ price: +(ask + i * 0.05).toFixed(2), quantity: aq, orders: 1 })),
});
export const quote = (last: number, o: { prev?: number; avg?: number; vol?: number; bq?: number; aq?: number } = {}): Quote => ({
  last_price: last, ohlc: { close: o.prev ?? 100 }, average_price: o.avg ?? last * 0.995, volume: o.vol ?? 600_000,
  buy_quantity: 50_000, sell_quantity: 20_000, depth: depth(last - 0.05, last, o.bq ?? 1000, o.aq ?? 200),
} as Quote);

/** IST wall-clock -> a Date (Thursday 12 Nov 2026 by default, a normal trading day). */
export const ist = (hhmm: string, date = "2026-11-12") => new Date(`${date}T${hhmm}:00+05:30`);

export function makeEnv(start = "10:30") {
  const dir = mkdtempSync(path.join(process.env.TEST_TMP ?? os.tmpdir(), "trader-test-"));
  let t = ist(start).getTime();
  const clock = { now: () => new Date(t), advance: (sec: number) => { t += sec * 1000; }, set: (hhmm: string) => { t = ist(hhmm).getTime(); } };
  const broker = new FakeBroker(clock.now);
  const quotes: Record<string, Quote> = {};
  const deps: Deps = {
    token: () => "test-token", now: clock.now, dir: () => dir,
    universe: async () => Object.keys(quotes).map((k) => k.replace("NSE:", "")),
    quotes: async (_t, syms) => Object.fromEntries(syms.filter((s) => quotes[`NSE:${s}`]).map((s) => [`NSE:${s}`, quotes[`NSE:${s}`]])),
    orders: async () => broker.orders, place: broker.place, cancel: broker.cancel, modify: broker.modify,
    brokerPositions: async () => broker.positions, tickOf: () => 0.05,
  };
  const control = (c: Record<string, unknown>) => writeFileSync(path.join(dir, "trader-control.json"), JSON.stringify({ mode: "paper", paused: false, flatten: false, scale: 0.5, ...c }));
  const seed = (s: Partial<State>) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "trader-2026-11-12.json"), JSON.stringify({ date: "2026-11-12", positions: [], trades: [], stopped: [], entries: {}, halted: {}, peak: {}, ...s }));
  };
  const state = (): State => JSON.parse(readFileSync(path.join(dir, "trader-2026-11-12.json"), "utf8"));
  const activity = () => readFileSync(path.join(dir, "activity-2026-11-12.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { dir, clock, broker, quotes, deps, control, seed, state, activity };
}
