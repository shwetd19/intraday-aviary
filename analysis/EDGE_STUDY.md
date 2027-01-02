# Does any entry have an edge? Every liquid stock, 123 days (Jun 23 - Dec 17 2026)

Why: the earlier replay (MOMENTUM_REPLAY.md) had 14 days and only stocks that ended up moving 4%+. This one has **1,632 stocks x 123 days** of
1-minute candles, including the stocks that faded. It replaces the conclusions of MOMENTUM_REPLAY.md (its "Catch the jump" result was luck).

Data: `scripts/fetch-minute.mjs` (on the server). Tests: `scripts/edge-study.mjs` (34 entries x 10 exits), `scripts/gap-fade-study.mjs` (stress test).
Limits: candles only, so the live "bulk buying" order-book check is not tested; stock list = stocks active in Nov-Dec 2026.

## Results
1. **Buying what is shooting up (or shorting what is falling) has no edge.** Hold, jump, breakout, opening range long, yesterday's high, pullback,
   top gainers, and a discretionary trader's pattern (5%+ up, +1% in 5 min, at the high; 5,683 cases) all average about 0% or less BEFORE the ~0.21% costs.
2. Why the screener list misleads: on Dec 17, 147 stocks crossed +4%. The 46 that finished 6%+ up (the list seen after the close) gained another
   +3.5% on average from there; the other 101 lost 1.0%. On most days the two groups together average below zero.
3. **One survivor here: gap fade (it later failed on unseen months, see Dec 31 at the end).** Open 3%+ above yesterday's close, price at 09:20 below the open, Rs 50 lakh+ traded -> short, 2% trail (1% after +5%).
   Net of charges and 0.05% slippage each way: +0.27% per trade (711 trades, t 3.2); older months +0.30%, newer +0.23%; data not looked at before
   (mostly Jun 22 - Aug 19) +0.21% (225 trades, t 1.3). Only stocks with intraday allowed: +0.29% (609).
   It is fragile: at 0.1% slippage +0.18%, at 0.2% -0.02%; entering 10 minutes late +0.04%; without the best 5% of trades 0.00%. July lost, November was flat.
   Account of Rs 10,000 cash, up to 5 trades a day at Zerodha's real leverage: about +Rs 57 a day, 64 green and 51 red days, worst day -742,
   worst losing stretch -3,049; with 0.1% extra slippage each way about +Rs 1 a day. Rs 2,000 cash, 2 trades: about +Rs 22 a day.
   Control (same stocks, first 5 minutes green): +0.02%. Mirror (gap down, then rising, buy): no edge.
4. Zerodha refuses intraday trading in about 1 in 10 of these stocks; the paper bots now skip them and size by the real leverage.

## Full table (gross % per trade, t by day; a trade needs about +0.21 to break even)
```
signal                                             n             3m           15m           60m         15:10       2%trail 2%stop->15:10  1%stop/3%tgt       1%trail     0.5%trail  2%stop/4%tgt
10:00 top 5 gainers, long                 OLD    360   -0.06 (-1.6)  -0.01 (-0.2)  -0.02 (-0.1)  -0.48 (-2.2)  -0.04 (-0.4)  -0.19 (-1.2)  -0.10 (-1.4)  -0.06 (-1.2)  -0.03 (-1.1)  -0.04 (-0.3)
                                          NEW    200   -0.09 (-2.0)   +0.03 (0.4)  -0.13 (-0.7)  -0.39 (-1.2)  -0.12 (-0.9)  -0.38 (-2.0)  -0.16 (-1.3)  -0.12 (-1.8)  -0.06 (-1.5)  -0.30 (-1.8)
10:00 top 5 losers, short                 OLD    360   -0.03 (-1.2)  -0.04 (-0.6)  -0.08 (-0.7)  -0.19 (-1.0)  -0.02 (-0.2)  -0.02 (-0.2)   +0.05 (0.6)   +0.06 (1.0)  -0.02 (-0.6)   +0.03 (0.2)
                                          NEW    200   -0.05 (-1.3)  -0.10 (-1.1)  -0.18 (-1.0)  -0.22 (-1.0)  -0.13 (-1.0)  -0.11 (-0.7)  -0.04 (-0.3)  -0.05 (-0.7)  -0.03 (-0.7)  -0.00 (-0.0)
10:00 top 5 unusual volume, with the move OLD    360   -0.09 (-2.5)  -0.16 (-2.7)  -0.45 (-4.3)  -0.88 (-4.7)  -0.29 (-3.2)  -0.51 (-4.1)  -0.28 (-4.1)  -0.12 (-2.4)  -0.06 (-2.3)  -0.46 (-4.1)
                                          NEW    200    +0.02 (0.5)   +0.19 (2.5)  -0.11 (-0.8)  -0.24 (-1.0)  -0.09 (-0.7)  -0.12 (-0.6)   +0.03 (0.3)   +0.04 (0.7)   +0.02 (0.4)  -0.12 (-0.7)
11:00 top 5 gainers, long                 OLD    360   -0.00 (-0.1)  -0.01 (-0.2)  -0.11 (-0.9)  -0.44 (-2.0)  -0.06 (-0.6)  -0.21 (-1.5)  -0.02 (-0.2)   +0.01 (0.3)   +0.02 (0.8)  -0.01 (-0.1)
                                          NEW    200    +0.01 (0.3)   +0.03 (0.3)  -0.27 (-1.7)  -0.68 (-3.0)  -0.07 (-0.5)  -0.30 (-1.7)   +0.04 (0.3)   +0.04 (0.4)   +0.05 (1.3)  -0.12 (-0.6)
11:00 top 5 losers, short                 OLD    360   -0.02 (-1.1)  -0.10 (-2.5)  -0.17 (-1.6)  -0.07 (-0.5)  -0.04 (-0.4)  -0.05 (-0.5)   +0.03 (0.4)  -0.04 (-0.7)   +0.00 (0.0)  -0.00 (-0.0)
                                          NEW    200   -0.04 (-1.2)  -0.08 (-1.6)  -0.17 (-1.4)  -0.18 (-0.9)  -0.03 (-0.3)  -0.04 (-0.3)   +0.07 (0.6)   +0.05 (0.6)   +0.01 (0.1)  -0.04 (-0.3)
11:00 top 5 unusual volume, with the move OLD    360   -0.01 (-0.6)  -0.02 (-0.4)  -0.22 (-2.4)  -0.67 (-3.7)  -0.22 (-2.6)  -0.56 (-4.8)  -0.19 (-2.5)  -0.07 (-1.5)   +0.02 (0.5)  -0.44 (-4.1)
                                          NEW    200    +0.03 (1.0)  -0.10 (-1.8)  -0.16 (-1.3)  -0.16 (-0.7)  -0.17 (-1.4)  -0.05 (-0.3)  -0.09 (-0.8)  -0.05 (-0.7)  -0.00 (-0.1)  -0.16 (-1.0)
Breakout bot long                         OLD  10025   -0.00 (-1.1)  -0.03 (-2.6)  -0.04 (-1.9)  -0.13 (-2.3)  -0.05 (-2.0)  -0.09 (-2.1)  -0.03 (-1.3)  -0.01 (-1.3)   +0.00 (0.7)  -0.09 (-2.3)
                                          NEW   5196   -0.01 (-1.2)  -0.02 (-1.8)  -0.02 (-1.0)  -0.01 (-0.1)   +0.02 (0.4)  -0.01 (-0.2)   +0.01 (0.3)   +0.04 (1.8)   +0.03 (3.6)  -0.00 (-0.0)
Breakout bot short                        OLD   6233   -0.03 (-5.2)  -0.04 (-1.4)   +0.00 (0.0)   +0.01 (0.1)   +0.02 (0.3)   +0.00 (0.0)   +0.02 (0.4)   +0.04 (1.2)   +0.02 (1.0)   +0.00 (0.1)
                                          NEW   3606   -0.03 (-4.4)  -0.01 (-0.8)  -0.02 (-0.8)  -0.10 (-1.7)  -0.02 (-0.5)  -0.06 (-1.2)   +0.01 (0.2)   +0.03 (1.3)   +0.01 (1.2)  -0.05 (-0.9)
Drop 2%/1m vol5x, any (short)             OLD    504   -0.12 (-1.8)  -0.10 (-0.9)   +0.14 (1.1)   +0.46 (2.5)   +0.06 (0.6)   +0.13 (0.9)   +0.10 (1.1)   +0.05 (0.9)   +0.02 (0.5)   +0.11 (0.9)
                                          NEW    390   -0.00 (-0.0)  -0.19 (-1.5)   +0.04 (0.3)  -0.02 (-0.1)   +0.00 (0.0)  -0.03 (-0.2)  -0.05 (-0.6)  -0.00 (-0.0)   +0.04 (1.0)  -0.03 (-0.2)
Hold: up 4%+ at day high                  OLD   7753   -0.01 (-1.3)  -0.05 (-2.9)  -0.11 (-3.9)  -0.23 (-3.0)  -0.09 (-2.9)  -0.14 (-2.7)  -0.07 (-3.1)  -0.03 (-1.9)   +0.01 (1.3)  -0.09 (-2.3)
                                          NEW   4776   -0.01 (-0.5)  -0.05 (-2.0)  -0.10 (-2.8)  -0.15 (-1.6)  -0.01 (-0.3)  -0.10 (-1.5)  -0.00 (-0.0)   +0.03 (1.6)   +0.01 (1.4)  -0.05 (-0.8)
Jump 2%/1m vol5x, any                     OLD    977   -0.02 (-0.4)  -0.02 (-0.2)  -0.36 (-3.3)  -0.54 (-3.9)  -0.10 (-1.5)  -0.28 (-2.9)  -0.01 (-0.1)   +0.01 (0.1)   +0.05 (1.7)  -0.07 (-0.9)
                                          NEW    685    +0.04 (0.6)  -0.17 (-1.8)  -0.39 (-3.7)  -0.35 (-2.6)   +0.01 (0.1)  -0.28 (-2.9)   +0.01 (0.2)   +0.04 (0.9)   +0.08 (2.0)  -0.09 (-1.0)
Jump 3%/1m vol3x, up 4%+                  OLD    172    +0.03 (0.2)  -0.06 (-0.2)  -0.69 (-2.2)  -1.01 (-2.6)  -0.34 (-2.3)  -0.49 (-2.2)  -0.04 (-0.3)   +0.05 (0.4)   +0.13 (1.4)  -0.30 (-1.6)
                                          NEW     99    +0.01 (0.1)  -0.36 (-1.6)  -1.21 (-3.8)  -1.17 (-2.8)  -0.02 (-0.1)  -0.34 (-1.2)   +0.05 (0.3)   +0.05 (0.4)   +0.14 (1.2)  -0.23 (-1.2)
ORB 5m, first-5m volume 10x, long         OLD    585    +0.02 (0.5)   +0.12 (1.4)   +0.04 (0.3)  -0.58 (-3.4)   +0.04 (0.5)  -0.30 (-2.4)   +0.10 (1.4)   +0.11 (2.5)   +0.05 (1.8)  -0.01 (-0.1)
                                          NEW    291   -0.01 (-0.2)   +0.11 (1.1)  -0.17 (-1.2)  -0.43 (-1.6)   +0.12 (1.2)  -0.08 (-0.4)  -0.03 (-0.4)   +0.08 (1.1)   +0.05 (1.0)   +0.01 (0.1)
ORB 5m, first-5m volume 10x, short        OLD    485    +0.08 (2.3)   +0.05 (0.7)   +0.01 (0.1)   +0.39 (2.2)   +0.19 (2.2)   +0.35 (2.5)   +0.25 (2.9)   +0.19 (3.7)   +0.11 (4.0)   +0.35 (2.8)
                                          NEW    292    +0.06 (0.9)   +0.07 (0.8)   +0.23 (1.4)   +0.20 (0.8)   +0.26 (2.2)   +0.14 (0.9)   +0.25 (2.4)   +0.16 (2.4)   +0.11 (3.1)   +0.15 (1.1)
ORB 5m, first-5m volume 3x, long          OLD   2033    +0.00 (0.1)   +0.07 (1.5)   +0.04 (0.7)  -0.22 (-2.1)   +0.00 (0.1)  -0.14 (-1.8)   +0.06 (1.3)   +0.07 (2.4)   +0.05 (2.8)  -0.04 (-0.7)
                                          NEW   1149    +0.03 (1.0)   +0.08 (1.6)  -0.02 (-0.2)  -0.14 (-0.9)   +0.13 (1.5)  -0.01 (-0.1)   +0.09 (1.5)   +0.14 (2.9)   +0.07 (3.1)   +0.11 (1.1)
ORB 5m, first-5m volume 3x, short         OLD   1776    +0.04 (1.9)   +0.01 (0.2)  -0.01 (-0.1)   +0.15 (1.4)   +0.10 (1.8)   +0.16 (1.8)   +0.10 (1.9)   +0.12 (3.2)   +0.08 (5.1)   +0.17 (2.0)
                                          NEW   1080    +0.03 (0.8)   +0.05 (0.9)   +0.13 (1.1)   +0.05 (0.3)   +0.12 (1.4)   +0.05 (0.5)   +0.13 (1.9)   +0.14 (3.0)   +0.07 (3.4)   +0.09 (0.9)
bounce to avg price, was down 4%+ (short) OLD   1865   -0.06 (-3.2)  -0.10 (-2.4)  -0.19 (-1.8)  -0.20 (-0.9)  -0.08 (-0.7)  -0.11 (-0.7)  -0.05 (-0.5)  -0.05 (-0.9)  -0.02 (-0.8)  -0.10 (-0.7)
                                          NEW   1792   -0.03 (-2.2)  -0.01 (-0.1)   +0.00 (0.1)  -0.21 (-1.8)  -0.13 (-1.3)  -0.13 (-1.2)  -0.05 (-0.7)   +0.03 (0.9)   +0.02 (1.9)  -0.12 (-1.1)
cross yesterday's high, big volume        OLD   7245   -0.00 (-0.0)  -0.01 (-1.1)  -0.04 (-2.1)  -0.18 (-3.4)  -0.07 (-2.5)  -0.14 (-3.4)  -0.06 (-2.6)  -0.02 (-1.3)  -0.00 (-0.1)  -0.10 (-2.9)
                                          NEW   3925   -0.01 (-0.8)  -0.03 (-2.0)  -0.04 (-1.6)  -0.05 (-0.6)  -0.01 (-0.2)  -0.04 (-0.7)   +0.01 (0.2)   +0.00 (0.1)  -0.00 (-0.1)  -0.01 (-0.2)
cross yesterday's low, big volume (short) OLD   4528   -0.03 (-3.8)  -0.02 (-1.1)  -0.01 (-0.2)   +0.05 (0.8)   +0.02 (0.5)   +0.02 (0.3)   +0.03 (0.6)   +0.04 (1.1)   +0.02 (1.1)   +0.02 (0.4)
                                          NEW   2737   -0.02 (-2.0)  -0.02 (-1.8)   +0.00 (0.2)  -0.05 (-0.8)  -0.03 (-0.7)  -0.04 (-0.9)  -0.00 (-0.1)   +0.01 (0.4)   +0.02 (1.3)  -0.04 (-0.8)
gap down 3%+, first 5m green, long        OLD    223    +0.07 (1.0)  -0.01 (-0.1)   +0.02 (0.1)   +0.11 (0.5)   +0.06 (0.4)   +0.08 (0.4)   +0.18 (1.4)   +0.13 (1.6)   +0.16 (2.9)   +0.20 (1.1)
                                          NEW    131   -0.11 (-1.1)   +0.13 (0.7)   +0.08 (0.3)   +0.42 (1.3)   +0.22 (0.8)   +0.22 (0.9)   +0.10 (0.7)   +0.05 (0.3)   +0.04 (0.6)   +0.16 (0.7)
gap down 3%+, first 5m red, short         OLD    145   -0.08 (-1.0)  -0.07 (-0.5)  -0.29 (-1.5)  -0.33 (-1.1)  -0.14 (-0.9)  -0.50 (-2.7)  -0.10 (-0.7)  -0.01 (-0.1)   +0.01 (0.2)  -0.38 (-2.2)
                                          NEW    142    +0.20 (2.3)   +0.09 (0.4)   +0.07 (0.2)  -0.14 (-0.3)   +0.20 (0.9)   +0.16 (0.5)   +0.29 (1.5)   +0.16 (1.5)   +0.17 (1.7)   +0.22 (0.7)
gap up 3%+, first 5m green, long          OLD    287   -0.06 (-0.8)  -0.23 (-1.9)  -0.29 (-1.5)  -0.95 (-3.4)  -0.26 (-2.2)  -0.51 (-3.1)  -0.02 (-0.1)   +0.04 (0.5)   +0.05 (1.0)  -0.23 (-1.4)
                                          NEW    200   -0.18 (-1.9)  -0.25 (-2.0)  -0.39 (-1.8)  -0.93 (-3.7)  -0.14 (-0.9)  -0.47 (-2.2)   +0.00 (0.0)  -0.16 (-2.5)  -0.09 (-1.9)  -0.29 (-1.7)
gap up 3%+, first 5m red, short           OLD    371    +0.06 (1.0)   +0.09 (0.8)   +0.13 (1.0)   +0.48 (2.5)   +0.51 (4.5)   +0.50 (3.3)   +0.41 (4.1)   +0.26 (3.7)   +0.12 (3.1)   +0.53 (4.0)
                                          NEW    288    +0.18 (3.3)   +0.22 (1.7)   +0.32 (2.0)   +0.40 (1.9)   +0.40 (3.1)   +0.41 (2.2)   +0.36 (3.3)   +0.23 (2.9)   +0.23 (4.3)   +0.46 (2.9)
move starts: +1.5% in 5m, vol 5x, long    OLD   4867   -0.01 (-0.5)  -0.04 (-1.6)  -0.10 (-2.6)  -0.19 (-2.4)  -0.07 (-2.1)  -0.16 (-2.9)  -0.07 (-2.3)  -0.01 (-0.8)   +0.01 (0.8)  -0.08 (-1.6)
                                          NEW   2835    +0.01 (0.3)  -0.07 (-2.0)  -0.10 (-2.2)  -0.07 (-0.7)  -0.05 (-1.1)  -0.07 (-1.1)  -0.03 (-0.9)   +0.03 (1.0)   +0.05 (3.3)  -0.03 (-0.5)
move starts: -1.5% in 5m, vol 5x, short   OLD   3042   -0.06 (-3.9)  -0.05 (-1.9)   +0.05 (1.1)   +0.23 (2.4)   +0.07 (1.6)   +0.12 (1.7)   +0.03 (0.8)   +0.01 (0.7)   +0.01 (0.7)   +0.11 (1.9)
                                          NEW   2035   -0.04 (-2.2)  -0.08 (-2.6)   +0.03 (0.6)   +0.09 (0.9)   +0.08 (1.8)   +0.10 (1.5)   +0.09 (2.5)   +0.06 (2.2)   +0.02 (1.7)   +0.12 (2.2)
pullback to avg price, was up 4%+         OLD   5556   -0.02 (-2.6)  -0.04 (-3.0)  -0.08 (-3.1)  -0.20 (-3.0)  -0.08 (-2.3)  -0.14 (-2.8)  -0.07 (-2.5)  -0.04 (-2.1)  -0.01 (-1.5)  -0.10 (-2.3)
                                          NEW   3363    +0.01 (0.5)  -0.04 (-2.0)  -0.07 (-2.3)  -0.14 (-1.9)  -0.05 (-1.2)  -0.11 (-2.0)  -0.07 (-2.5)  -0.03 (-1.5)  -0.01 (-0.9)  -0.10 (-2.1)
screener gainer 5%+, +1% in 5m, at high   OLD   3573    +0.01 (0.8)  -0.05 (-1.9)  -0.13 (-2.9)  -0.28 (-2.9)  -0.04 (-1.1)  -0.16 (-2.4)  -0.04 (-1.5)   +0.01 (0.7)   +0.04 (2.9)  -0.08 (-1.8)
                                          NEW   2110   -0.01 (-0.3)  -0.05 (-1.3)  -0.12 (-1.9)  -0.19 (-1.9)  -0.00 (-0.0)  -0.13 (-1.9)   +0.02 (0.6)   +0.06 (2.6)   +0.03 (1.9)  -0.06 (-1.1)
screener gainer 8%+, +1% in 5m, at high   OLD   1237    +0.05 (1.4)  -0.00 (-0.1)  -0.17 (-2.1)  -0.53 (-3.7)   +0.07 (1.3)  -0.15 (-1.5)   +0.12 (2.3)   +0.06 (1.7)   +0.06 (2.6)   +0.03 (0.4)
                                          NEW    768   -0.01 (-0.4)  -0.13 (-1.9)  -0.19 (-1.8)  -0.25 (-1.8)  -0.06 (-0.9)  -0.22 (-2.2)   +0.04 (0.6)   +0.06 (1.6)   +0.03 (1.1)  -0.03 (-0.3)
screener loser 5%+, -1% in 5m, at low (short)OLD    886   -0.09 (-3.9)  -0.19 (-2.9)  -0.34 (-2.9)  -0.33 (-1.1)  -0.09 (-0.9)  -0.16 (-0.9)  -0.08 (-1.1)  -0.03 (-0.7)  -0.01 (-0.3)  -0.14 (-1.0)
                                          NEW    772   -0.08 (-2.1)  -0.18 (-2.1)  -0.18 (-1.2)  -0.48 (-2.3)  -0.20 (-2.0)  -0.37 (-2.2)  -0.16 (-2.0)  -0.06 (-1.2)   +0.01 (0.4)  -0.23 (-1.4)
short: down 4%+ at day low                OLD   3810   -0.04 (-3.3)  -0.11 (-4.0)  -0.19 (-3.2)  -0.23 (-1.2)  -0.09 (-0.9)  -0.16 (-1.1)  -0.08 (-1.0)  -0.04 (-1.1)  -0.01 (-1.1)  -0.15 (-1.1)
                                          NEW   3151   -0.04 (-3.8)  -0.04 (-0.9)  -0.05 (-0.7)  -0.23 (-1.6)  -0.12 (-1.2)  -0.20 (-1.4)  -0.07 (-0.9)  -0.02 (-0.7)   +0.01 (0.7)  -0.14 (-1.1)
short: down 7%+ at day low                OLD    468   -0.09 (-2.3)  -0.19 (-2.0)  -0.32 (-2.1)  -0.29 (-0.9)  -0.02 (-0.1)  -0.11 (-0.6)  -0.05 (-0.4)   +0.02 (0.3)   +0.05 (0.9)  -0.13 (-0.8)
                                          NEW    471   -0.05 (-1.0)  -0.13 (-1.5)  -0.18 (-0.8)  -0.60 (-2.1)  -0.18 (-1.1)  -0.40 (-1.8)  -0.15 (-1.2)  -0.02 (-0.2)   +0.01 (0.2)  -0.23 (-1.1)
strong move: +3% in 15m, vol 5x, long     OLD   3628    +0.00 (0.1)  -0.02 (-0.6)  -0.10 (-1.9)  -0.29 (-3.0)  -0.05 (-1.2)  -0.23 (-3.5)  -0.04 (-1.3)   +0.02 (1.0)   +0.03 (1.9)  -0.10 (-2.2)
                                          NEW   2190   -0.01 (-0.2)  -0.13 (-3.2)  -0.21 (-3.4)  -0.17 (-1.6)  -0.11 (-2.5)  -0.17 (-2.2)  -0.05 (-1.3)   +0.03 (0.9)   +0.04 (1.9)  -0.10 (-1.7)
strong move: -3% in 15m, vol 5x, short    OLD   1402   -0.09 (-4.3)  -0.11 (-2.0)  -0.07 (-1.0)   +0.16 (1.0)  -0.03 (-0.6)   +0.00 (0.0)  -0.01 (-0.2)  -0.02 (-0.9)  -0.01 (-0.7)  -0.00 (-0.0)
                                          NEW    924   -0.04 (-1.1)  -0.09 (-1.4)  -0.04 (-0.4)  -0.02 (-0.1)  -0.01 (-0.1)  -0.01 (-0.1)   +0.02 (0.4)   +0.01 (0.4)   +0.04 (1.7)   +0.06 (0.7)
```

## Dec 21: replay of the Magpie paper bot (`scripts/nobook-study.mjs`)
1,632 stocks, 125 days (Jun 23 - Dec 21), MIS-allowed stocks only, 5 trades at once of Rs 10,000, 0.05% slippage each way.
Check against live paper: Dec 21 replay +499 vs live +476 (44 vs 31 trades); Dec 18 from 10:39 replay -790 vs live +232. Close on one day, not the other.
- As running: 5,851 trades, **-0.21% per trade after charges, about -Rs 740 a day, 24 green days of 125**; -0.11% even with zero slippage.
- Time stops (cut a trade not in profit after 15/30/60 min): worse (-0.21 to -0.24%) - more trades, more charges. The losers are trades closed
  within 5 minutes (2,691 trades, -0.38% each); trades held 30+ min are about +0.15%. Shorts lose more than longs (-0.27 vs -0.19%).
- Bigger traded value (Rs 5/10 Cr, Rs 10/25 lakh last minute), 7%+ movers, 2% rise in 5 min, 1% stops, breakeven stops: none better.
- Least bad: entries to 11:00, longs only, 1 entry per stock, trail 1% once +2%: -0.16% per trade (-0.06% with no slippage), -Rs 265 a day.
Conclusion: two green paper days are not borne out by 125 days. No version of this rule is positive.

## Dec 24: does the market's direction decide which days the "no book check" rules win? (scripts/regime-study.mjs)

125 days, 1,632 stocks, 5,851 trades, net of charges and 0.05% slippage per side. Every trade was tagged with the share of all stocks that were up (and the mean stock change) at its signal minute.

- Base bot: -0.21% per trade, 24 green days of 125. Neither long nor short trades made money in ANY breadth bucket (-0.09% to -0.50%).
- Trade WITH the market (long when >50% of stocks up, short when <50%): -0.25% per trade, WORSE than no filter. Stricter versions (55%/45%, 60%/40%, mean change beyond +-0.5%) were worse again in the 1st half.
- Trade AGAINST the market (control): -0.16%, the least bad, still negative.
- Decide the day's direction at 09:45 from the mean change, trade only that way: -0.24% to -0.36%. Average profit per day by market type at 09:45 was negative in every bucket (-475 to -1,073 per day); strongly rising mornings were the worst (0 green days of 17).
- Conclusion: a market-direction (trend-day) filter does not rescue this entry. Dec 22 (+4,320 live paper) is after the end of this data (it stops at Dec 21) so it is one more good day, not evidence for a filter.

### Dec 24: fewer trades per day (scripts/select-study.mjs, same 125 days)
Taking only the FIRST N trades of each day: N=3 -0.13%/trade, N=5 -0.11% (about -Rs 30/day vs -739 unfiltered, 2nd half -0.02%), N=8 -0.14%, N=12 -0.17%, N=20 -0.19%. Ranking by last-minute value (hindsight) was no better (-0.14%). Stricter volume or move thresholds barely helped (-0.16% to -0.26%). So the gain is from paying fewer charges, not from picking better trades; still slightly negative. Shipped as paper bot finch (cap 5 trades/day).

## Dec 31: gap fade on months nobody had looked at
Data: 1,503 stocks, every minute, Jan 6 - Dec 31 2026. Rules fixed before the run. Net of charges and 0.05% slippage each way.

**Gap fade does not hold up.** Jan 7 - Jun 22 (new): **-0.34% a trade, t -2.9, 1,821 trades**. Jun 23 - Dec 17 (where it was found): +0.28%.
From Dec 18: -0.31% (37 trades). Good months were Aug, Sep and Oct only.
Limits: not filtered to stocks with intraday allowed (that list is not kept for past days). Script: `scripts/holdout-study.mjs` (get the data with `scripts/fetch-minute.mjs 6`).
