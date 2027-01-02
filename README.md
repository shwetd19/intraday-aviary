# Intraday Aviary

**An open, paper-first lab for NSE intraday trading bots on Zerodha Kite, with a flock of named bots, 125 days of replays, and an honest record of what did and did not work.**

[![CI](https://github.com/shwetd19/intraday-aviary/actions/workflows/ci.yml/badge.svg)](https://github.com/shwetd19/intraday-aviary/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

> **Read this first.** After testing 1,632 stocks over 123 trading days, almost every "buy the mover" idea averaged about 0% *before* costs
> and about −0.2% per trade *after* them. Nothing in this repo is a proven money-maker. The value here is the **machinery** (live feed, paper
> bots, a hardened real-order path, replays) and the **evidence** ([LEARNINGS.md](LEARNINGS.md)), so you can test your own idea quickly and honestly.
> This is not financial advice. See the [disclaimer](#disclaimer).

## What is in the aviary

Seven bots watch the same live ticks side by side, all in **paper mode by default**. Each differs from its neighbours in a few settings, so
after a few days the dashboard shows which rule actually pays.

| Bot | Idea in one line | Status |
|---|---|---|
| 🦅 **Falcon** | Dives on a 5-minute candle that closes above the day's high on 5x normal volume | active (paper) |
| 🦉 **Owl** | At 09:20, shorts stocks that gapped up 3%+ and are already falling | active (paper); passed the 123-day test, then lost on months it had not seen |
| 🪶 **Heron** | Momentum, but patient: waits for the order book to agree | active |
| 🐦 **Magpie** | Same as Heron, ignores the order book, grabs every shiny mover | active |
| 🌅 **Lark** | Magpie, mornings only, longs only | active |
| 🐤 **Finch** | Magpie, stops after five trades a day | active |
| 🕊️ **Albatross** | Magpie with a wide 3% trailing stop, lets winners glide | active |

Plus a retired flock (Kingfisher, Stork, Wren, Sparrow, Crow and the legacy lab). Full rules, evidence and ids: **[BOTS.md](BOTS.md)**.

## Why this exists

Most retail algo projects show a green backtest. This one is built the other way round:

- **Costs are first-class.** Real Zerodha intraday charges (about 0.106% round trip) and slippage are in every number. Gross and net are always shown separately.
- **Paper cannot place orders, by construction.** Paper bots are wired to a broker that throws on `place/modify/cancel`. Going live is a per-bot switch you type `LIVE` to confirm, it expires at midnight, and it has a budget and a loss limit.
- **The real-order path is defended.** Exchange-side stop orders that trail, a software stop behind them, restart recovery, a margin check, a 15:10 square-off, a per-bot loss limit that flattens and drops the bot back to paper, and a profit lock. All tested against a deliberately unreliable fake broker.
- **Every claim has a script.** `scripts/` holds the replays and studies behind the numbers. Anyone can rerun them on their own data.

## See it first (no Zerodha account)

```bash
git clone https://github.com/shwetd19/intraday-aviary.git
cd intraday-aviary
npm ci
npm run demo              # then open http://127.0.0.1:3101
```

![The dashboard in demo mode: seven paper bots, their profit through the day and their running totals](docs/dashboard-demo.png)

The demo uses **invented stocks and random trades**, not real results. It needs Node 22+, uses no Kite keys and cannot place orders.

## Quick start (paper, 10 minutes)

You need: Node 22+, a Zerodha account, and a [Kite Connect](https://developers.kite.trade/) developer app (paid; market data needs it).

```bash
git clone https://github.com/shwetd19/intraday-aviary.git
cd intraday-aviary
cp .env.example .env      # fill KITE_API_KEY and KITE_API_SECRET; leave everything else
npm ci
npm test                  # 80+ tests, no network, no broker needed
npm run dev               # http://localhost:3000
```

In the Kite developer console set the redirect URL to `http://localhost:3000/api/kite/callback`. Open the site, **log in with Zerodha** (the access
token expires every morning around 06:00 IST, so log in before 09:15), and the bots start on the live feed. Open `/activity` for the flock and
`/bots/heron` (or any id from [BOTS.md](BOTS.md)) for one bot.

To run it on a server with HTTPS and a local Postgres: `docker compose up -d --build` (see [deploy/README.md](deploy/README.md)).

## Going live (read all of it)

Real money is off until **you** switch one bot on, on its own page, and type `LIVE`. Before you do:

1. Paper trade for weeks, not days. The promotion rule in [CONTRIBUTING.md](CONTRIBUTING.md#when-does-a-bot-deserve-real-money) is deliberately strict.
2. Zerodha only accepts API orders from a **whitelisted static IP** (Kite developer console, Profile, IP Whitelist; one change per week). Set `EXPECTED_IP` in `.env`; the readiness check at `/api/trader/preflight` will tell you if it does not match.
3. Start tiny. Each bot has a budget and a loss limit (default ₹100); when it is hit the bot sells everything real and continues as paper.
4. Know that Zerodha lets an order be changed only 25 times; the bot trails its exchange stop in 0.4% steps for that reason ([LEARNINGS.md](LEARNINGS.md#operations)).
5. You are responsible for compliance with SEBI and exchange rules for algorithmic trading in your situation.

## How it works

```
Kite WebSocket ticks ──► candle builder ─► Falcon (5-min breakout)
                    └──► momentum engine ─► Owl, Heron, Magpie, Lark, Finch, Albatross
                                │
        paper fills ◄───────────┤───────────► real orders (only if that bot is LIVE today)
                                │                 entry (marketable limit) → exchange stop → trailing → exit
                                ▼
                    data/ (JSON, JSONL) ─► dashboard (Next.js) ─► optional Postgres mirror
```

More in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). The rulebook for Falcon is [docs/FALCON_RULES.md](docs/FALCON_RULES.md).

## Repository map

| Path | What |
|---|---|
| `lib/momentum/` | the momentum engine, the bot flock (`variants.ts`), per-bot control (`botControl.ts`) |
| `lib/breakout/` | Falcon: rules, 5-minute candles, engine, ticker |
| `app/` | the Next.js dashboard and API routes |
| `scripts/` | replays and studies (`edge-study`, `replay-momentum`, `exit-study`, `gap-fade-study`, ...) |
| `analysis/` | written results of those studies |
| `tests/` | unit and fault-injection tests (`fakeBroker.ts` fails on purpose) |
| `db/` | optional Postgres schema (also supports Supabase) |

## Contributing

Ideas, replays, new bots and honest negative results are all welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md). The one rule: **report net of
charges, per day, on many days.**

## Disclaimer

This software is provided for research and education, "as is", with no warranty. It can lose real money, quickly. Past or simulated results do
not predict future results. Nothing here is investment advice or a recommendation to trade. This project is not affiliated with, endorsed by or
supported by Zerodha, Kite or any exchange. "Zerodha" and "Kite" belong to their owners. Do not redistribute exchange or broker market data
you downloaded with it; it is licensed to you, not to the public.

## License

[MIT](LICENSE)
