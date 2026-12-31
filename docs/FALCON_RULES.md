# Falcon's rulebook

Falcon is the 5-minute volume-breakout bot (`lib/breakout/`, id `breakout`). These are **starting values to test, not proven settings**; in a
123-day test its entries were about flat before costs (see [LEARNINGS.md](../LEARNINGS.md)). Every number below is an environment variable
(`BRK_*`, see `.env.example`).

## A. Before the market opens (08:45-09:10)

Download the NSE instrument list from Kite and keep stocks that meet all of these:

- Ordinary equity (EQ series), priced ₹20-₹2,000.
- Average daily traded value over the last 20 days of at least ₹3 crore, so you can get in and out.
- Circuit band of 10% or 20%. Skip 2% and 5% band stocks: they lock at the limit and you cannot exit.
- Not in T2T/BE, ASM or GSM series.
- Intraday (MIS) allowed on Zerodha.

For each stock compute the **normal volume of each 5-minute slot** (the average of that same slot over the last 20 days), because volume is
naturally high at the open and close and low at lunch. Note the previous close, yesterday's high and the circuit limits.

## B. During the day

Subscribe to the filtered stocks on the Kite WebSocket (full mode). Build 5-minute candles (open, high, low, close, volume as the change in
cumulative volume) and a running VWAP. Check the rules **only when a candle closes**, never mid-candle.

## C. When to buy (all must be true), 09:30-14:30

1. **Volume spike:** the candle's volume is at least 5x the normal volume for that slot.
2. **Breakout:** the candle closes above the day's high so far (not counting itself).
3. **Strong close:** the candle is green and closes in the top 30% of its own range.
4. **Above VWAP.**
5. **Not chasing:** up no more than 7% from yesterday's close and at least 5% below the upper circuit.
6. **Book (optional):** total buy quantity / total sell quantity of at least 1.2 and a spread of 0.2% or less.
7. **Account limits:** no trade in this stock yet today, fewer than 3 positions open, daily loss limit not reached.

Entry is a LIMIT at the current price + 0.1%; if it is not filled within 2 minutes, cancel it. Shorts are the mirror image
(`BRK_SHORTS=false` for longs only).

## D. Stop and size

- Stop = the breakout candle's low minus one tick. If that is more than 2% below the entry, skip the trade.
- R = entry minus stop (risk per share). Quantity = (0.5% of capital) / R, so every loser costs about the same.
- As soon as the buy fills, place the stop **at the exchange**, so it protects you if the bot or the internet dies.

## E. When to sell

1. Stop hit: the exchange order exits.
2. At entry + 1R the stop moves to entry (plus charges). The trade cannot lose from here.
3. At entry + 2R sell half.
4. The other half exits when a candle closes below the lowest low of the previous 3 candles.
5. Failed breakout: a candle closes back below VWAP before +1R: sell everything.
6. Close everything at 15:10.

## F. Daily safety

Stop taking new trades after a realised loss of 1.5% of capital or 3 losing trades. Log **every** signal, including the ones you did not take, with
the reason (`data/signals-DATE.jsonl`): you will need it when you adjust the rules.

## Setting it up

You need a Kite Connect developer account (paid), a daily login before 09:15, a computer that runs 09:00-15:30 without sleeping, and a
whitelisted static IP for real orders. Build in three stages: backtest (`npm run backtest`), paper trade for weeks, then go live small.
Check Zerodha's and SEBI's current rules for retail algorithmic trading before you do.
