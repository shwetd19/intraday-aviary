# What we learned

Two months of building, paper trading, replaying and (briefly, tiny) real trading on NSE intraday stocks via Zerodha Kite, in the order of
how much each lesson cost. Numbers are net of charges unless marked gross. Dates are 2026. Details and tables live in [`analysis/`](analysis/).

## The five findings that matter

1. **Costs decide almost everything.** Zerodha intraday charges are about 0.106% of traded value per round trip; with slippage a trade needs
   to gain roughly **0.21%** just to break even. Over 123 days, buying what is shooting up (or shorting what is falling) averaged **about 0%
   gross**, so about -0.2% net per trade. The more trades a bot takes, the more it pays.
2. **Almost no entry has an edge.** 34 entry rules x 10 exit rules on 1,632 stocks x 123 days (`scripts/edge-study.mjs`): top gainers, volume
   spikes, opening-range breakouts, yesterday's-high breaks, pullbacks and a discretionary trader's pattern (up 5%+, up another 1% in 5 minutes,
   at the high; 5,683 cases) were all about zero before costs.
3. **The one survivor failed on new data.** Gap fade (Owl) made +0.27% net per trade over 711 trades (t = 3.2) on the 123 days it was found on.
   With the rules fixed first, it then **lost 0.34% per trade over 1,821 trades (t = -2.9)** on Jan 7 - Jun 22, months no earlier test had used.
   It was already fragile: about zero at 0.2% slippage per side, if entered 10 minutes late, or without its best 5% of trades.
4. **Single days lie, in both directions.** The same bot made +₹1,919 on one day and -₹41 on another; the "best exit rule" on one day was the
   *worst* on the next (`scripts/exit-study.mjs`). Judge on many days, count each day once, and require it to beat a random-entry control.
5. **The screener list is hindsight.** On one day 147 stocks crossed +4%. The 46 that ended 6%+ up (the list you see after the close) gained
   another 3.5% from there; the other 101 lost 1.0%. You can see the winners in the list, but you cannot know at entry time which they are.

## Strategy

- **Perfect hindsight is huge, and useless.** On a typical day 87 of 138 big movers had a 5%+ swing from low to high and a dozen had 10%+.
  The bots' stops and entries are not the reason the money was missed: the winners and the spike-and-fade losers look the same when you enter.
- **Late is worse.** Entries after 11:30 were the worst bucket in early data; extending the cutoff to 15:00 did not help in the 40-day replay
  (-21.8k vs -21.9k), and entries only in the last half hour lost -6.5k.
- **Trade count is the enemy.** The one change that clearly helped in replay was capping trades per day (Finch): -0.21% to -0.11% per trade.
  Fewer, not more.
- **Exit rules look like noise at small samples.** Wider trails (Albatross) and loosening the tightening step beat the 1% tight trail by about
  8k over 40 days in replay, and a "give back half of a good morning and stop" day rule roughly doubled the number of green days (10 to 23 of
  40). Both still lost money in total. They limit damage; they do not create an edge.
- **Rupee loss limits per trade backfire.** A ₹20-₹100 per-trade loss limit with a 15-minute no-progress exit cut trades that would have
  recovered and multiplied the count (Wren): -18,830 over 12 days. Percent stops with a trailing stop did better.
- **Order-book imbalance carries almost no information after charges** on a retail feed (about one snapshot a second, 0.24 s late). It is fine as
  a risk exit, not as an entry filter. Whether Heron's book check adds value is still open.
- **Short squeezes happen.** Shorts on stocks already down 7%+ lost almost every day in replay; shorts on gap-ups looked like the one winning idea, then lost on unseen months.
- **Surviving a loss limit is a feature.** A per-bot loss limit that flattens the bot and then continues as paper caps a bad day without ending
  the experiment.

## Method

- **Pre-register the rules.** Before trusting a bot with money: at least 10 trading days (a day counts once; 1,181 trades on 3 days is 3
  samples), 100+ trades under the same rules, beats a random-entry control on the same days (`analysis/gate_audit.py`), positive after real
  charges, not driven by one day or one stock (drop the best trade and it must stay positive), and it must survive weak market days.
- **Do not change rules mid-session.** Every mid-day tweak (a profit lock that force-sold open trades, a looser runner exit, a ratchet stop that
  sold a stock at +0.06% before it ran +5.7%) cost more than it saved and contaminated the sample. Freeze rules for days.
- **Keep a running count of everything you tested** ([`analysis/VARIANTS.md`](analysis/VARIANTS.md)): with 9 families and 64 combinations, the
  best-looking one is likely luck.
- **Replays are pessimistic and blind to the book.** Minute candles with a stop checked against the low first overstated losses (a replay day
  said -2,289; paper said -111). The order-book check cannot be replayed at all. Use replays to *compare* rules, not to forecast profit.
- **Gross and net are different numbers.** Report both. One early stretch had positive gross profit and a net loss because charges were 136%
  of the gross.
- **Keep any LLM out of the execution loop.** Use it to read logs and write code; let plain, tested code place orders.

## Operations

These cost real time. Most apply to anyone building on Kite Connect.

- **The access token expires every morning (~06:00 IST) and cannot be automated.** Several days had no data because nobody logged in. Add an
  alert (this repo supports an optional ntfy push) and log in before 09:15; the Owl bot only works if you are logged in at 09:20.
- **Market data needs the paid Connect plan.** The free personal API gives orders but not quotes or history.
- **Orders need a whitelisted static IP** (Kite developer console, Profile, IP Whitelist; one change a week, instant). A cloud function or a
  serverless host without a static IP cannot place orders. Keep the server's address fixed.
- **One order can be modified only 25 times.** A trailing exchange stop that moves on every tick hits the cap within half an hour and is
  then refused thousands of times (it is retried from every poll). The bot moves the stop in 0.4% steps at least 10 s apart and freezes it after
  the first refusal, with the software stop still trailing in front.
- **Zerodha refuses intraday (MIS) on about 1 in 10 stocks.** Check each stock's real leverage before sizing; the bots skip the ones that are refused.
- **Stock lists matter.** A list limited to 10%/20% circuit-band stocks with 20 days of history missed F&O names and new listings that dominated
  the day's top movers. The momentum bots build their own list (about 2,900 EQ stocks, ₹20-₹5,000, not 2%/5% bands) plus a live ₹2 Cr traded check.
- **Put the stop at the exchange, not only in software.** If the server dies, the stop still exists. The exit then converts that stop into the
  exit in a single call, so a rejected call leaves the stop in place (never cancel first).
- **Test with an unreliable fake broker.** `tests/fakeBroker.ts` fails, times out after accepting an order, and fills partially. That found the
  duplicate-order and orphaned-position bugs before real money did.
- **Mirror the data, back it up.** A server was lost once with all its history. Keep a nightly copy of `data/` and the database somewhere else.
- **Do not copy `token.json`.** It is a live session.

## What is still open

- Does the order-book check (Heron vs Magpie) help or hurt on live data? Needs weeks of days.
- Can anything cut the trade count by half without cutting the winners? (Cap, 3% entry threshold, one entry per stock: all small, all still negative.)
- Is there any regime filter (market breadth, gap-up days) that separates days these bots earn from days they give it back?

If you have data or an idea, [open an issue](https://github.com/shwetd19/intraday-aviary/issues) or a PR.
