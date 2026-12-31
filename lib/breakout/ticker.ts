import { parseTicks, type Tick } from "./candles";

/**
 * B. Kite WebSocket ticker in full mode (prices, volume, VWAP, buy/sell totals, 5-level depth) for up to 3000 instruments.
 * Reconnects with backoff and re-subscribes. Uses Node's built-in WebSocket (Node 22+).
 */
export class KiteTicker {
  private ws: WebSocket | null = null;
  private tokens: number[] = [];
  private stopped = false;
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  lastMessageAt = 0;
  connected = false;

  private apiKey: string;
  private accessToken: () => string | null;
  private onTicks: (t: Tick[]) => void;
  private log: (type: string, msg: string) => void;
  constructor(apiKey: string, accessToken: () => string | null, onTicks: (t: Tick[]) => void, log: (type: string, msg: string) => void) {
    this.apiKey = apiKey; this.accessToken = accessToken; this.onTicks = onTicks; this.log = log;
  }

  start(tokens: number[]) {
    this.tokens = tokens.slice(0, 3000);
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    try { this.ws?.close(); } catch { /* already closed */ }
    this.ws = null; this.connected = false;
  }

  private connect() {
    const at = this.accessToken();
    if (!at || this.stopped) return;
    this.lastMessageAt = Date.now();
    const ws = new WebSocket(`wss://ws.kite.trade?api_key=${encodeURIComponent(this.apiKey)}&access_token=${encodeURIComponent(at)}`);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true; this.retry = 0; this.lastMessageAt = Date.now();
      for (let i = 0; i < this.tokens.length; i += 500) {
        const part = this.tokens.slice(i, i + 500);
        ws.send(JSON.stringify({ a: "subscribe", v: part }));
        ws.send(JSON.stringify({ a: "mode", v: ["full", part] }));
      }
      this.log("info", `Live price feed connected (${this.tokens.length} stocks, full mode)`);
    };
    ws.onmessage = (ev) => {
      this.lastMessageAt = Date.now();
      if (typeof ev.data === "string") {
        try { const m = JSON.parse(ev.data); if (m.type === "error") this.log("warn", `Price feed: ${m.data}`); } catch { /* ignore */ }
        return;
      }
      try { const t = parseTicks(ev.data as ArrayBuffer); if (t.length) this.onTicks(t); } catch (e) { this.log("error", `Price feed parse: ${(e as Error).message}`); }
    };
    ws.onclose = () => {
      this.connected = false;
      if (this.stopped) return;
      const wait = Math.min(30_000, 1000 * 2 ** this.retry++);
      this.log("warn", `Price feed disconnected; reconnecting in ${Math.round(wait / 1000)}s`);
      this.timer = setTimeout(() => this.connect(), wait);
    };
    ws.onerror = () => { /* onclose follows */ };
  }

  /** Force a reconnect if nothing (not even a heartbeat) arrived for a while. */
  watchdog(maxSilentMs = 20_000) {
    if (!this.stopped && this.ws && Date.now() - this.lastMessageAt > maxSilentMs) {
      this.log("warn", "Price feed silent; reconnecting");
      try { this.ws.close(); } catch { /* ignore */ }
    }
  }
}
