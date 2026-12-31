-- Lab tables (paper experiments + market snapshots). Safe to re-run.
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

alter table public.shadow_trades   enable row level security;
alter table public.post_exit       enable row level security;
alter table public.watch_snapshots enable row level security;
revoke all on public.shadow_trades, public.post_exit, public.watch_snapshots from anon, authenticated;
grant all on public.shadow_trades, public.post_exit, public.watch_snapshots to service_role;
grant all on all sequences in schema public to service_role;
notify pgrst, 'reload schema';
