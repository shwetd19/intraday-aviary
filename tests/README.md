# Tests

Run: `npm test`  (Node runs the TypeScript directly; `tests/hooks.mjs` resolves the extensionless imports).

`fakeBroker.ts` is an unreliable broker on purpose: calls can fail, time out after the broker accepted the order, and fill partially.
Nothing in the tests can reach Zerodha. Real orders are impossible: the trader only gets the fake `place/modify/cancel`.
