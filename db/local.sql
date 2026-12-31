-- Plain Postgres schema for the local database on the server (no Supabase roles). Safe to re-run; the app applies it on first use.
create table if not exists public.trades (
  id          bigserial primary key,
  trade_date  date        not null,
  mode        text        not null check (mode in ('paper','live')),
  symbol      text        not null,
  qty         int         not null,
  entry       numeric     not null,
  exit        numeric     not null,
  pnl         numeric     not null,           -- net of estimated charges
  fees        numeric     not null default 0,
  held_min    int,
  entry_at    timestamptz not null,
  exit_at     timestamptz not null,
  why_buy     text,                           -- plain-English reason for the buy
  why_sell    text,                           -- plain-English reason for the sell
  exit_reason text,                           -- target | stop (broker) | time stop | ...
  features    jsonb,                          -- signal values at entry (imbalance, spread, vwap dist...)
  unique (mode, symbol, entry_at)
);
create index if not exists trades_date_idx on public.trades (trade_date);

create table if not exists public.events (
  id         bigserial primary key,
  at         timestamptz not null,
  event_date date        not null,
  type       text        not null,            -- entry | exit | risk | warn | error | info
  symbol     text,
  msg        text        not null,
  data       jsonb
);
create index if not exists events_date_idx on public.events (event_date, at);

create table if not exists public.orders_log (
  order_id   text primary key,
  order_date date        not null,
  symbol     text        not null,
  side       text        not null,
  status     text,
  qty        int,
  filled     int,
  price      numeric,
  avg_price  numeric,
  tag        text,                            -- 'atrader' = placed by the bot, null = placed by hand
  placed_at  timestamptz,
  raw        jsonb
);
create index if not exists orders_date_idx on public.orders_log (order_date);

create table if not exists public.daily_summary (
  summary_date date not null,
  mode         text not null,
  pnl          numeric,
  trades       int,
  wins         int,
  notes        text,
  primary key (summary_date, mode)
);

create table if not exists public.knowledge_notes (
  id         bigserial primary key,
  created_at timestamptz not null default now(),
  kind       text not null,                   -- strategy | lesson | rule | research | ops
  title      text not null,
  body       text not null,
  tags       text[] not null default '{}'
);

create table if not exists public.shadow_trades (
  id          bigserial primary key,
  trade_date  date        not null,
  strategy    text        not null,           -- exit-variants | rvol | late
  variant     text        not null,           -- e.g. 'V1 no early exit' or 'paper-run'
  symbol      text        not null,
  qty         int         not null,
  entry       numeric     not null,
  exit        numeric     not null,
  pnl         numeric     not null,           -- net of estimated charges
  fees        numeric     not null default 0,
  entry_at    timestamptz not null,
  exit_at     timestamptz not null,
  exit_reason text,
  live_entry  boolean     not null default false,
  features    jsonb,
  rvol        numeric,
  unique (strategy, variant, symbol, entry_at)
);
create index if not exists shadow_trades_date_idx on public.shadow_trades (trade_date, strategy);

create table if not exists public.post_exit (
  id             bigserial primary key,
  trade_date     date        not null,
  symbol         text        not null,
  exit_at        timestamptz not null,
  exit_price     numeric     not null,
  exit_reason    text,
  pnl            numeric,
  best_after_pct  numeric,                    -- highest price in the 60 min after our exit, % vs our exit price
  worst_after_pct numeric,
  after5_pct     numeric,
  after15_pct    numeric,
  after30_pct    numeric,
  after60_pct    numeric,
  unique (symbol, exit_at)
);

create table if not exists public.watch_snapshots (
  id        bigserial primary key,
  at        timestamptz not null,
  snap_date date        not null,
  top       jsonb,                            -- the candidates the bot was watching
  gainers   jsonb                             -- the market's top gainers (liquid, price <= 1000) at that moment
);
create index if not exists watch_snapshots_date_idx on public.watch_snapshots (snap_date, at);
