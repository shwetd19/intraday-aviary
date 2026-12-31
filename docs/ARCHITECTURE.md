# Architecture

## Data flow

1. **Feed.** `lib/breakout/ticker.ts` opens one Kite WebSocket (full mode) for the stock universe and fans ticks out to every bot.
2. **Falcon** (`lib/breakout/`) builds 5-minute candles and applies the rulebook in [FALCON_RULES.md](FALCON_RULES.md).
3. **The flock** (`lib/momentum/engine.ts`) evaluates each momentum bot once a second on the latest tick per stock. Bots differ only by the
   settings in `lib/momentum/variants.ts`.
4. **Fills.** A bot in *paper* mode simulates fills at the bid/ask. A bot in *live* mode (today only) sends real orders through `lib/kite.ts`.
5. **State** is plain JSON/JSONL files under `data/` (`trader-DATE.json`, `shadow/<bot>/...`, `signals-DATE.jsonl`, `activity-DATE.jsonl`). The
   dashboard reads them; a Postgres/Supabase mirror (`lib/db.ts`, `db/`) is write-only and optional.

## The real-order path (momentum engine, `live` positions only)

```
entry: marketable LIMIT (MIS)  ->  cancel if unfilled after 6 s
fill  : place an exchange SL order (trailing: moved in 0.4% steps, 10 s apart, frozen after Zerodha's 25-change limit)
exit  : convert the SL to a LIMIT in ONE call (never cancel first), retry up to 8 times
guards: margin check, skip stocks you hold by hand, 15:10 square-off, restart recovery from broker orders,
        per-bot loss limit (sell all, continue as paper after a minute), profit lock (3% of budget, keep 50% of the peak)
```

Paper bots are given a broker whose `place/modify/cancel` throw. See `tests/momentumLive.test.ts` and `tests/fakeBroker.ts` for the fault
injection (lost replies, timeouts after the broker accepted, partial fills, restart mid-trade).

## Per-bot control

`data/bots.json` holds `{ mode: off | paper | live, budget, maxLoss, liveDay }` per bot (`lib/momentum/botControl.ts`). A bot is live only if
`liveDay` is today, so it reverts to paper overnight. The dashboard requires typing `LIVE` to switch one on, and the API checks that the
caller's cookie is the Kite session saved on the server (`lib/auth.ts`).

## Sizing

Buying power per position = (budget + that mode's realised P&L today) x leverage / max positions, using each stock's real MIS leverage.

## Folders

`app/` Next.js pages and API routes · `lib/` engines, Kite client, fees, DB · `scripts/` research · `analysis/` results · `tests/` · `db/` schemas · `deploy/` Caddy + notes.
