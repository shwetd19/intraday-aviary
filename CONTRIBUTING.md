# Contributing

Thank you for helping. This is a research lab, so **honest negative results are as welcome as ideas that work.**

## Your first contribution

You don't need a Zerodha account, API keys or trading knowledge.

1. **Pick something.** [Good first issues](https://github.com/shwetd19/intraday-aviary/labels/good%20first%20issue) name the file to open and how to
   check the result. Comment on the issue so two people don't do the same work. For a typo or a small fix, just open the PR.
2. **Set up.** Fork the repo, then (Node 22+):

   ```bash
   git clone https://github.com/YOUR-NAME/intraday-aviary.git
   cd intraday-aviary
   npm ci
   npm run demo        # the dashboard with made-up data: http://127.0.0.1:3101
   ```

3. **Make the change** on a branch. The demo reloads as you edit `app/`.
4. **Check it.** CI runs the same two commands on your PR:

   ```bash
   npm test            # a few seconds; no network or broker needed
   npm run build       # also type-checks the app
   ```

5. **Open the PR.** A draft is fine if you want early feedback. For a visible change, add a demo screenshot.

Stuck, or have a question? Ask in [Discussions](https://github.com/shwetd19/intraday-aviary/discussions) or on the issue.

### Where things are

| You want to change | Look in |
|---|---|
| The dashboard | `app/(app)/`, shared pieces in `app/ui/` |
| A bot's settings, or a new bot | `lib/momentum/variants.ts` |
| How the bots enter, trail and exit | `lib/momentum/engine.ts`, `lib/breakout/` |
| Charges | `lib/fees.ts` |
| The demo data | `scripts/demo.mjs` |
| Studies and replays | `scripts/`, results in `analysis/` |

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains how they fit together.

## Ground rules

1. **Never commit secrets or personal data**: API keys, tokens, `.env`, `data/`, your account numbers, balances, trade history, server IPs or
   domains. A pre-commit check is a good idea (`git diff --cached | grep -iE "api_key|secret|token"`).
2. **Paper first.** A new bot ships in paper mode. Real-money code changes need tests against `tests/fakeBroker.ts`.
3. **Report net of charges.** Use `lib/fees.ts`. Show gross and net separately, and include slippage (we use 0.05% each way by default).
4. **Count days, not trades.** Trades inside one day are correlated. Report the number of days, the number of green days, and a day-level
   t-statistic. One good day is not evidence.
5. **Say what you tested.** Add a row to [analysis/VARIANTS.md](analysis/VARIANTS.md) for every variant you try, including the ones that failed.

## Running on live prices

`npm run dev` starts the app on http://localhost:3000. It needs Kite keys in `.env`; see the [README](README.md#quick-start-paper-10-minutes).
Tests run TypeScript directly (`tests/register.mjs`), and nothing in them can reach Zerodha.

## Adding a bot

See [BOTS.md](BOTS.md#adding-your-own-bird). In short: add an entry to `VARIANTS` in `lib/momentum/variants.ts`, run the tests, run it on paper
for days, replay it with `scripts/replay-momentum.mjs`, and record the result. Pick a bird name.

## When does a bot deserve real money?

Set in advance, so nobody can move the goalposts after seeing the result:

- At least **10 trading days** and **100 trades** under the same frozen rules.
- Beats a **random-entry control** on the same days, and is net-positive on most days (day-level t-statistic above about 2).
- **Positive after real charges** and slippage.
- **Not driven by one day or one stock**: remove the best trade and it must stay positive.
- Judged on **weak market days** too, not only trend days.
- Then real money only in small steps, with a per-bot loss limit. More size multiplies whatever the strategy really has.

## Pull requests

- One idea per PR; explain the evidence in the description.
- Add or update tests. Keep `npm test` and `npm run build` green.
- Do not include market data you downloaded from a broker or exchange; it is licensed to you only.
- By contributing, you agree that your work is released under the [MIT license](LICENSE).
