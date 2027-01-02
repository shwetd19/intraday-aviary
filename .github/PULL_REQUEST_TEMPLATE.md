## What and why

<!-- A sentence or two is enough for a small change. Add "Fixes #123" if there is an issue, and a screenshot if something looks different. -->

## Checklist
- [ ] `npm test` and `npm run build` pass
- [ ] No secrets, tokens, `data/`, account details or market data files

<!-- Only for strategy or order changes; delete this part otherwise. -->
## Evidence
- Days tested / green days:
- Net of charges (with slippage), not only gross:
- Control (random entry) result:
- [ ] New bots start in paper mode; real-order changes have fake-broker tests
- [ ] Added a row to `analysis/VARIANTS.md` if I tested a new variant
