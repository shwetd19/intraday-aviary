# Contributing

Thank you for helping. This is a research lab, so **honest negative results are as welcome as ideas that work.**

## Ground rules

1. **Never commit secrets or personal data**: API keys, tokens, `.env`, `data/`, your account numbers, balances, trade history, server IPs or
   domains. A pre-commit check is a good idea (`git diff --cached | grep -iE "api_key|secret|token"`).
2. **Paper first.** A new bot ships in paper mode. Real-money code changes need tests against `tests/fakeBroker.ts`.
3. **Report net of charges.** Use `lib/fees.ts`. Show gross and net separately, and include slippage (we use 0.05% each way by default).
4. **Count days, not trades.** Trades inside one day are correlated. Report the number of days, the number of green days, and a day-level
   t-statistic. One good day is not evidence.
5. **Say what you tested.** Add a row to [analysis/VARIANTS.md](analysis/VARIANTS.md) for every variant you try, including the ones that failed.

## Development

```bash
npm ci
npm test            # node's built-in test runner; no network or broker needed
npm run dev         # http://localhost:3000
npm run build       # type-checks the whole app
```

Tests run TypeScript directly (`tests/register.mjs`). Nothing in them can reach Zerodha.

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

## Good first issues

Better docs, a CSV export of trades, a nightly backup script, a Docker healthcheck, a broker adapter interface (so other brokers can plug in),
new studies in `scripts/`, replay speed-ups, and translations of the dashboard.
