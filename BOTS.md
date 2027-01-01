# The Aviary: every bot, by name

Each bot has a **codename** (what you see), an **id** (the URL `/bots/<id>`, the folder `data/shadow/<id>/`), and rules you can read in code.
The momentum bots are defined in [`lib/momentum/variants.ts`](lib/momentum/variants.ts); Falcon in [`lib/breakout/`](lib/breakout/).

All bots start in **paper** mode. Evidence below is net of Zerodha charges unless it says "gross". Treat every number as "what happened in this
sample", not as a forecast; see [LEARNINGS.md](LEARNINGS.md) for how much to trust it.

## Active

| Codename | id | Idea | Entries | Exits |
|---|---|---|---|---|
| 🦅 **Falcon** | `breakout` | A 5-minute candle closes above the day's high (below the low for shorts) on 5x the normal volume for that slot, green, closing in the top 30% of its range, above VWAP, stock not already up more than 7%. | 09:30-14:30, max 3 open | Stop under the candle low (skip if more than 2% away), half off at 2R, trail the rest, 15:10 flat |
| 🦉 **Owl** | `owl` | Gap fade: stocks that opened 3%+ above yesterday's close and are below the open at 09:20 (already falling) are shorted, most traded first. | once, 09:20 | Buy back 2% above the low since (1% once +5%), or 15:10 |
| 🪶 **Heron** | `heron` | Up (or down) 5%+, near the day's high (low), another 1%+ in the last 5 minutes, **order book 2x buyers (sellers)** and the last minute's trades buy-heavy. Confirms for 5 seconds. | 09:20-14:30, 5 open, same stock up to 3x | 2% stop that trails, 1% once +3% |
| 🐦 **Magpie** | `magpie` | Heron without the order-book and trade-flow checks. Answers: do those checks help, or only block good moves? | same as Heron | same as Heron |
| 🌅 **Lark** | `lark` | Magpie, but longs only, each stock once, entries only until 11:00. | 09:20-11:00 | trail tightens to 1% once +2% |
| 🐤 **Finch** | `finch` | Magpie, but it stops after the first five trades of the day (charges are the enemy). | same as Magpie, 5 trades | same as Magpie |
| 🕊️ **Albatross** | `albatross` | Magpie, but the stop trails **3%** behind the best price and never tightens, so winners glide. | same as Magpie | 2% first stop, 3% trail |

### What we know about each

- **Falcon.** In a 123-day test over every liquid stock its entries were about flat gross (within a few hundredths of a percent per trade either side of zero, depending on the exit) and lost after
  costs. Its "swap the weakest trade for a new signal" feature lost money on every day it was used and is off by default.
- **Owl.** Passed the 123-day test it was found on (+0.27% net per trade, 711 trades, t = 3.2), then lost on months no earlier test had used
  (-0.34% per trade, 1,821 trades, t = -2.9, Jan 7 - Jun 22 2026). Past tests do not show a lasting profit. It is a paper test.
- **Heron vs Magpie.** The order-book check kept Heron out of several large movers the discretionary trader who inspired it was buying. Whether it
  adds value is still open; both are about 0% gross over 123 days.
- **Lark.** The least bad no-book variant in the 125-day replay (-0.16% per trade vs -0.21%). Still negative.
- **Finch.** The trade cap was the one change that clearly helped in replay (-0.21% to -0.11% per trade): most losses are charges on many small trades.
- **Albatross.** In a 40-day replay a 2% first stop with a 3% trail and no tightening lost about -13k vs -22k for the 1% tight trail, and was green
  on 16 of 40 days vs 10. Still negative. It is a paper test.

## Retired

| Codename | Was | Why it was retired |
|---|---|---|
| 🐦‍⬛ **Crow** (`momentumStrict`) | Strict 7%+ momentum | Stricter was worse |
| 🐦 **Sparrow** (`momentum`) | The original: up 5%+, 3 positions, to 12:00 | No edge in the 123-day test |
| 🐧 **Wren** / **Wren-30** (`momentumUser`, `momentumUser30`) | Tight rupee loss limits (₹100 / ₹30 per trade) plus a 15-minute no-progress exit | Cuts trades that would have recovered and multiplies the count; charges dominate (-18,830 and -28,809 over 12 days) |
| 🦢 **Stork** (`momentumHold`) | Hold: 4%+, 6 positions, 2% stop/trail, 1% trail after +5% | -2,966 over 13 days after slippage |
| 🐟 **Kingfisher** (`momentumJump`) | "Catch the jump": 3% in a minute on 3x volume | Looked good on 14 days (+377); the 123-day test showed it was luck |
| 🐦 **Starling** (`fire`), **Nightjar** (`fireshort`), **Cuckoo** (`fireRun`) | The "firehose": take every long (short) signal, with a variant that rides winners | -4,851 / -1,014 / -3,236 over 3 days; gross was already negative |
| 🦜 **Pelican** (`basket`) | Buy a basket of 1-5% risers at 09:30, six exit styles | About -0.02% gross per trade pooled |
| 🦤 **Dodo** (the legacy lab: `old`, `strict`, `band`, `rvol`, `wbneg`, `late`, `short`, `dip`) | Eight paper variants of the first breakout trader | All negative or noise |

The experiments that were *replays* rather than bots (exit rules V0-V8 on real entries, the gate audit of ~34 entry features) are tallied in
[analysis/VARIANTS.md](analysis/VARIANTS.md). Add a line there whenever you test something new: every extra variant makes the best-looking
one more likely to be luck.

## Adding your own bird

1. Add an entry to `VARIANTS` in `lib/momentum/variants.ts` (a name, a title, one paragraph of `about`, and a `cfg`).
2. `npm test`, then run it on paper for days, not hours.
3. Replay it on history with `scripts/replay-momentum.mjs` (add a scenario) and record the result in `analysis/VARIANTS.md`.
4. Open a PR; see [CONTRIBUTING.md](CONTRIBUTING.md).
