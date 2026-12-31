import { appendFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";

/**
 * Corporate-announcement recorder (paper-only data collection, never affects trading).
 * Every ~5 minutes we ask NSE for today's corporate announcements and append the new ones to news-DATE.jsonl:
 *   { seq, t (when NSE published), seen (when we fetched it), s (symbol), cat (NSE category), txt (short NSE summary), file (PDF link) }
 * Offline we can then check whether stocks with an announcement (and what kind) trade differently from the rest.
 * NSE blocks plain scripts, so we first load the home page for a cookie and send browser-like headers; any failure is swallowed.
 */
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";
const EVERY_MS = 5 * 60_000;
let lastRun = 0;
let running = false;
let cookie = "";
let cookieAt = 0;
const seen = new Map<string, Set<string>>(); // date -> seq ids already written

async function getCookie(): Promise<string> {
  if (cookie && Date.now() - cookieAt < 20 * 60_000) return cookie;
  const r = await fetch("https://www.nseindia.com/", { headers: { "user-agent": UA, accept: "text/html" }, signal: AbortSignal.timeout(15_000) });
  const set = (r.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  cookie = set.map((c) => c.split(";")[0]).join("; ");
  cookieAt = Date.now();
  return cookie;
}

const ddmmyyyy = (date: string) => date.split("-").reverse().join("-"); // 2026-11-09 -> 09-11-2026

function loadSeen(dir: string, date: string): Set<string> {
  let s = seen.get(date);
  if (s) return s;
  s = new Set();
  const f = path.join(dir, `news-${date}.jsonl`);
  if (existsSync(f)) {
    for (const line of readFileSync(f, "utf8").split("\n")) {
      if (!line) continue;
      try { s.add(String(JSON.parse(line).seq)); } catch {}
    }
  }
  seen.set(date, s);
  return s;
}

/** Fire-and-forget; call as often as you like, it runs at most every 5 minutes. */
export function recordNews(dir: string, date: string) {
  if (process.env.TRADER_NEWS === "false" || running || Date.now() - lastRun < EVERY_MS) return;
  running = true;
  lastRun = Date.now();
  (async () => {
    try {
      const ck = await getCookie();
      const d = ddmmyyyy(date);
      const r = await fetch(`https://www.nseindia.com/api/corporate-announcements?index=equities&from_date=${d}&to_date=${d}`, {
        headers: { "user-agent": UA, accept: "application/json", referer: "https://www.nseindia.com/companies-listing/corporate-filings-announcements", cookie: ck },
        signal: AbortSignal.timeout(20_000),
      });
      if (!r.ok) throw new Error(`NSE announcements HTTP ${r.status}`);
      const rows = (await r.json()) as { seq_id?: string; an_dt?: string; symbol?: string; desc?: string; attchmntText?: string; attchmntFile?: string }[];
      if (!Array.isArray(rows)) return;
      const done = loadSeen(dir, date);
      const now = new Date().toISOString();
      const lines: string[] = [];
      for (const x of rows) {
        const id = String(x.seq_id ?? "");
        if (!id || done.has(id)) continue;
        done.add(id);
        lines.push(JSON.stringify({ seq: id, t: x.an_dt, seen: now, s: x.symbol, cat: x.desc, txt: (x.attchmntText ?? "").slice(0, 400), file: x.attchmntFile }));
      }
      if (lines.length) {
        mkdirSync(dir, { recursive: true });
        appendFileSync(path.join(dir, `news-${date}.jsonl`), lines.join("\n") + "\n");
      }
    } catch (e) {
      cookie = ""; // force a fresh cookie next time
      console.error("news recorder:", (e as Error).message);
    } finally {
      running = false;
    }
  })();
}
