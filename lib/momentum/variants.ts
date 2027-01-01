import { mcfg, type MCfg } from "./engine";

/**
 * THE AVIARY: the momentum bots that run side by side on the same live ticks. Each differs from the others in a few settings only, so
 * after some days the activity page shows which rules actually pay. They start in PAPER mode; real money is a deliberate per-bot switch
 * on the website (see README "Going live").
 *
 * A bot's `name` is its id: it is the folder under data/shadow/<name>/ and the URL /bots/<name>.
 *
 * Retired after a test on 1,632 stocks x 123 days (analysis/EDGE_STUDY.md) showed their entries had no edge even before charges:
 * Kingfisher (catch the jump), Stork (hold), Wren (tight rupee loss limit), Sparrow (the original 5% momentum bot), Crow (strict).
 * See BOTS.md for what each one did.
 */
const heron = () => ({ ...mcfg(), longMinChg: 5, shortMinDrop: 5, maxPositions: 5, entryFrom: 9 * 60 + 20, entryTo: 14 * 60 + 30, nearExtremePct: 1, rise5Pct: 1, confirmSec: 5, tightAfterPct: 3, tightTrailPct: 1, maxEntriesPerStock: 3, cooldownMin: 1 });
export type Variant = { name: string; title: string; about: string; cfg: () => MCfg };

export const VARIANTS: Variant[] = [
  {
    // Looked good on the 123 days it was found on (+0.28% a trade) but lost on the earlier months nobody had looked at (-0.34%, Jan - Jun 2026).
    // See analysis/EDGE_STUDY.md, Dec 31.
    name: "owl", title: "Owl (gap fade)",
    about: "Once a day at 09:20: shorts up to 5 stocks that opened 3%+ above yesterday's close and are already falling, the most traded first. Buys back 2% above the lowest price since (1% once 5% in profit) or at 15:10. It made money from August to October 2026 but lost from January to June, so past tests do not show a lasting profit. Needs the bot to be running and logged in at 09:20, otherwise it skips the day.",
    cfg: () => ({ ...mcfg(), longs: false, shorts: true, maxPositions: 5, entryFrom: 9 * 60 + 20, entryTo: 9 * 60 + 24, maxEntriesPerStock: 1, tightAfterPct: 5, tightTrailPct: 1, gapMinPct: 3 }),
  },
  {
    // A discretionary trader's pattern: stocks up 7-16%, at the day's high, up another 1.4-3.4% in 5 minutes on heavy volume; the same stock
    // traded again. As a fixed rule over 123 days this made about 0% before charges.
    name: "heron", title: "Heron (book-confirmed momentum)",
    about: "Patient: waits for the order book to agree. Stocks already up 5%+ (or down 5%+ for shorts), near the day's high (low), that moved another 1%+ in the last 5 minutes with heavy buying (selling) in the order book and in the last minute's trades. 2% stop loss that follows the price, 1% once 3% in profit. Up to 5 positions, the same stock up to 3 times. Entries 09:20-14:30.",
    cfg: () => heron(),
  },
  {
    // Same as Heron without the order-book checks, to see whether they help or only block good moves.
    name: "magpie", title: "Magpie (no book check)",
    about: "Grabs every shiny mover. Same as Heron, but it ignores the order book (shares waiting to buy vs sell) and the last-minute buy/sell split: it only needs the price rule (up 5%+, another 1%+ in 5 minutes, near the day's high; mirror for shorts) and Rs 5 lakh traded in the last minute. Tells us whether those checks help or only block good moves.",
    cfg: () => ({ ...heron(), bookRatio: 0, flowRatio: 0 }),
  },
  {
    // Least-bad version in a 125-day replay of the no-book rule (-0.16% per trade vs -0.21%).
    name: "lark", title: "Lark (mornings only)",
    about: "The early bird. Same as Magpie, but only buys (no shorts), only until 11:00, each stock once a day, and the stop tightens to 1% below the high once the trade is 2% up. The least bad version in a 125-day test, still a small loss there; running it shows whether live prices agree with that test.",
    cfg: () => ({ ...heron(), bookRatio: 0, flowRatio: 0, shorts: false, entryTo: 11 * 60, maxEntriesPerStock: 1, tightAfterPct: 2 }),
  },
  {
    // 125-day replay of the no-book rules: taking only the first 5 trades of each day cut the loss from -0.21% to -0.11% per trade.
    name: "finch", title: "Finch (first five trades)",
    about: "Counts to five, then stops. Same as Magpie, but it stops after the first 5 trades of the day. In a 125-day test the daily trade cap was the one change that clearly helped: most of the loss was charges on many small trades. It was still slightly negative there, so this is a test, not a promise.",
    cfg: () => ({ ...heron(), bookRatio: 0, flowRatio: 0, maxTradesPerDay: 5 }),
  },
  {
    // 40-day replay (Nov 2 - Dec 29) of the no-book rules: the 1% trail after +3% sold winners early. A 2% first stop with a 3% trail and no
    // tightening lost -13.2k vs -21.9k and was green on 16 of 40 days (10 for Magpie's setting). Still negative, so this is a paper test.
    name: "albatross", title: "Albatross (wide trail)",
    about: "Long glides. Same as Magpie, but the stop that follows the price stays 3% behind the best price and never tightens to 1%, so winners are held longer. The first stop is still 2% below the buy price. In a 40-day replay this lost less than the 1% tight trail (still negative), so this is a test, not a promise.",
    cfg: () => ({ ...heron(), bookRatio: 0, flowRatio: 0, trailPct: 3, tightAfterPct: 0 }),
  },
];
