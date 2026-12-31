# Security

This software can place real orders with a real brokerage account. Treat security reports as urgent.

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private reporting: *Security > Report a vulnerability* on this repository. Include what you
found, how to reproduce it and the impact. We aim to answer within a few days.

## What counts

- Anything that lets an unauthenticated visitor change a bot's mode, place or cancel orders, or read the Kite token.
- Secrets or personal data committed to the repo or its history.
- Logic bugs in the real-order path that could place unintended orders (duplicates, orphaned positions, wrong side or size).

## Hardening checklist for your own deployment

- **Never commit** `.env`, `data/` (it holds `token.json`, a live broker session) or database dumps. `.gitignore` already excludes them.
- Put the dashboard behind HTTPS (the compose file uses Caddy) and, better, behind an IP allowlist or VPN: the control endpoints check the
  Kite session cookie, but a public page is still an attack surface.
- Use a long random `POSTGRES_PASSWORD`; the database port is not published.
- Register a **static IP** with Zerodha and set `EXPECTED_IP`; do not share that IP.
- Keep `NOTIFY_NTFY_TOPIC` (if used) long and random; messages are generic and contain no money or symbols.
- Real orders need a per-bot switch typed as `LIVE` that expires at midnight; keep budgets and loss limits small.
- Rotate the Kite API secret if it ever appears in a log, screenshot or chat.
