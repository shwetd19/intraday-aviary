# Deploying on a small VPS

Any Linux server with Docker works. Because Zerodha only accepts API orders from a **registered static IP**, pick a provider that gives you a
fixed IPv4 and do not recreate the server casually.

1. **DNS.** Point an A record (for example `bots.example.com`) at the server's IPv4.
2. **Kite developer console** (developers.kite.trade):
   - App: set the Redirect URL to `https://<your-domain>/api/kite/callback` and the Postback URL to `https://<your-domain>/api/kite/postback`.
   - **Profile > IP Whitelist**: add the server's IPv4 (needed only for real orders; one change per calendar week).
3. **On the server:**

       curl -fsSL https://get.docker.com | sh
       git clone https://github.com/shwetd19/intraday-aviary.git && cd intraday-aviary
       cp .env.example .env && nano .env     # KITE_API_KEY, KITE_API_SECRET, a long random POSTGRES_PASSWORD
       printf 'DOMAIN=<your-domain>\nAPP_URL=https://<your-domain>\nEXPECTED_IP=<server-ipv4>\n' >> .env
       docker compose up -d --build

4. Open `https://<your-domain>`, log in with Zerodha (every trading morning before 09:15), and watch `/activity`.
5. Update with `git pull && docker compose up -d --build app`. Do not rebuild while real positions are open.
6. Check the outbound IP: `curl -4 https://ifconfig.me` must equal `EXPECTED_IP`.

## Optional extras

- `NOTIFY_NTFY_TOPIC` (a long random topic on https://ntfy.sh) sends a generic phone alert when the daily login is missing.
- `deploy/killswitch.mjs` is an independent broker-side loss limit meant to run from cron; it is dry-run by default and **untested against the
  live API**: read it before you rely on it.
- Back up `data/` and the Postgres volume off the server (the `data/` folder holds a live session in `token.json`: encrypt or exclude it).
