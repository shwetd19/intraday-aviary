-- Trading app schema. Safe to re-run.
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

-- Lock the tables down: only the server (service key / direct connection) can read or write.
alter table public.trades          enable row level security;
alter table public.events          enable row level security;
alter table public.orders_log      enable row level security;
alter table public.daily_summary   enable row level security;
alter table public.knowledge_notes enable row level security;
revoke all on public.trades, public.events, public.orders_log, public.daily_summary, public.knowledge_notes from anon, authenticated;

-- The server key (service_role) needs explicit rights after the schema is recreated.
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
notify pgrst, 'reload schema';
