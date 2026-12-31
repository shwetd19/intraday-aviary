> Superseded on Dec 17 by [EDGE_STUDY.md](EDGE_STUDY.md) (123 days, every liquid stock). "Catch the jump" did not hold up there.

# Momentum replay, 12 trading days (Nov 26 - Dec 11 2026)

Data: 1-minute candles of every NSE stock (Rs 20-5000, >= Rs 2 Cr traded) that touched +4% or -7% on the day, 115-288 stocks a day
(`scripts/fetch-movers.mjs`). Replay: `node scripts/replay-momentum.mjs <dir>`.

Entries are price-only (up 4%+, close within 0.5% of the day high, above VWAP, green minute, >= Rs 2 Cr traded). The live bots also need the
order book and last-minute trades to be buy-heavy: that cannot be replayed, so live entries are a subset of these. Fills: next minute's open
+0.05%, stops at the trigger price -0.05%, the minute's low checked before its high. Zerodha intraday charges included.

| Variant (6 x Rs 8,300 unless noted) | Trades | Win % | Net after charges | Gross | Charges |
|---|---|---|---|---|---|
| Discretionary rules, Rs 100 limit, 15-min no-progress exit | 1374 | 31 | -18,830 | -7,174 | 11,656 |
| Discretionary rules, Rs 30 limit | 1947 | 19 | -28,809 | -12,297 | 16,512 |
| Discretionary rules without the 15-min exit | 442 | 31 | -2,779 | +985 | 3,765 |
| Hold: 2% stop and trail, 1% trail after +5%, entries to 14:00 (**Stork**) | 341 | 37 | -398 | +2,514 | 2,912 |
| same, zero slippage | 336 | 40 | +2,000 | +4,870 | 2,870 |
| Original momentum (5%+, 3 x Rs 16,600, to 12:00) | 152 | 34 | -1,117 | +1,520 | 2,637 |
| Shorts only (down 7%+) | 22 | 18 | -2,101 | | |

Findings
- Tight rupee limits and the 15-minute exit cut trades that would have recovered and multiply the number of trades; charges then dominate.
- Holding with a 2% trail is about break-even after realistic slippage, positive before it: the edge, if any, is in the few big runners
  (Dec 11: BANCOINDIA +621 and +326, SWIGGY +516, SYMBIOTEC +341, HPL +311).
- Relative-volume filters (2x/3x/5x) and stricter gain thresholds (5%, 6%) did not help consistently.
- Shorts on stocks already down 7%+ lost on almost every day.
- 12 days is a small sample; nothing here is tuned beyond picking the simplest design that held up.

## Dec 14 update: 13 days (Nov 26 - Dec 14), Hold design, ideas from the Dec 14 log

Same replay, Dec 14 added (184 movers). Hold = 4%+, 6 x Rs 8,300, 2% stop/trail, 1% after +5%, entries 09:20-14:00.

| Variant | Trades | Win % | Net | Gross | Verdict |
|---|---|---|---|---|---|
| Hold as run (longs + shorts) | 370 | 35 | -2,966 | +190 | |
| Hold, zero slippage | 365 | 38 | -342 | +2,772 | |
| **Hold, longs only** (shipped) | 365 | 35 | -2,812 | +299 | better or equal on 11 of 13 days |
| longs, skip if up >3% in last 5 min | 376 | 36 | -3,949 | -749 | worse |
| longs, skip if up >2% in last 5 min | 331 | 36 | -5,593 | -2,771 | worse |
| longs, entries from 09:45 | 281 | 35 | -3,265 | -881 | worse |
| longs, entries from 10:00 | 263 | 38 | -679 | +1,548 | mixed: 6 days better, 7 worse |
| longs, 1 entry per stock | 364 | 37 | -1,501 | +1,592 | mixed: 6 days better, 7 worse |
| longs, up 4-10% only | 332 | 37 | -1,724 | +1,101 | mixed |
| longs, 2-minute confirm | 326 | 35 | -5,064 | -2,292 | worse |
| longs, relative volume >= 3 | 406 | 36 | -3,327 | +125 | worse |
| shorts only (to 12:00) | 28 | 18 | -2,656 | -2,413 | shorts lose |

- Not chasing (the obvious lesson from Dec 14's 2-3 minute stop-outs) made it worse: the stocks that jump fastest also include the runners.
- 10:00 start and one entry per stock look better in total, but each wins on only about half of the days: driven by a few days, not adopted.
- The replay cannot see the order-book / bulk-buying check. Live Hold made -13 on Dec 14 where the price-only replay made -2,232,
  so the live filter may be doing real work; judge on live paper days.
- Breakout bot (live paper log, not replayed): swap exits lost on Dec 10 (-107, 2), Dec 11 (-110, 4), Dec 14 (-458, 20; the other 16
  trades +366). Fixed: a trade must be open 10 min before it can be swapped out (BRK_SWAP_MIN_HOLD_MIN), and the new signal must pass
  every check before the old trade is closed (four Dec 14 swaps closed a trade for a signal that was then refused).

## Day-level rules (Dec 14): profit lock, profit target, day loss cap — `DAYRULES=1 node scripts/replay-momentum.mjs <dir>`

Day P&L marked every minute (closed + open at the minute close, after charges). Tested on Hold longs, Hold longs 1/stock, Hold longs from 10:00.
Lock (once +300/500/800/1000, close all and stop if it falls to 50-70% of the peak), target (+500/+1000), loss cap (-500/-800) and combinations:
**every one of 39 combinations is negative over 13 days** (best: from 10:00 + loss 500, -496; Hold longs as live: -2,813, best rule -1,758).
Locks help on the days that peaked and faded but cut the days that kept running (Dec 11 1/stock: 1,405 -> 198); loss caps cut the bad days
but also the days that recovered. A day rule cannot create an edge the trades do not have: gross before slippage is about +Rs 210/day,
charges about Rs 240/day and slippage about Rs 190/day.

## "Catch the jump" (Dec 15), 14 days incl. Dec 15 — `BURST=1 node scripts/replay-momentum.mjs <dir>`

Top-mover lists from Dec 15 (RICOAUTO, LOKESHMACH, SJVN, GALAPREC, AGIIL ...): the bots traded most of them but bought
after the jump. Burst entry = price up X% over the last W minutes on minute volume >= K x the day's average minute (replaces "at the day high").
- 1.5-3% over 3-5 minutes: all negative (-393 to -9,018). The jump is over by then.
- 2% in 1 minute: -1,048 (vol 3x) / +258 (vol 5x). 3% in 1 minute, vol 3x, trail 2%, entries 09:20-14:00: -32 on 31 trades.
- **3% in 1 minute, vol 3x, trail 2%, entries 09:16-15:00: +377 on 44 trades, 9/14 days green** -> shipped as paper bot Kingfisher.
- Shorts on 1-minute drops (stocks down 7%+): negative in every setting (3-4 trades, 0-33% wins).
- "any gain >= 2%" (+896) is NOT valid: the data only holds stocks that later reached +4%, so it is biased upward.
- Replay Hold longs on Dec 15: +14; the live Hold bot lost -993 that day, so live is not beating the replay.
