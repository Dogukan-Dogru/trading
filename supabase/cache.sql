-- Piyasa Takip: shared market-data cache (needed when the app runs on Vercel).
-- Run once in Supabase: Dashboard → SQL Editor → New query → paste this file → Run.
-- Safe to re-run.
--
-- Prices and the symbol list are the same for every user, so these tables have no
-- user_id. Only the backend reads and writes them, with the secret key: row-level
-- security is on with no policies, and the browser roles (anon, authenticated) have
-- no privileges at all, so the public API cannot touch them.

create table if not exists public.candles (
  symbol     text not null,
  "interval" text not null,
  ts         bigint not null,            -- UTC epoch seconds (daily bars at 00:00 UTC)
  open       double precision not null,
  high       double precision not null,
  low        double precision not null,
  close      double precision not null,
  volume     double precision not null default 0,
  primary key (symbol, "interval", ts)  -- also serves every read (symbol + interval, ordered by ts)
);

create table if not exists public.series_meta (
  symbol     text not null,
  "interval" text not null,
  last_fetch double precision not null,  -- epoch seconds of the last Yahoo fetch
  primary key (symbol, "interval")
);

create table if not exists public.symbol_universe (
  symbol   text primary key,
  name     text not null,
  market   text not null,
  ticker   text not null,
  currency text not null,
  updated  double precision not null
);

do $$
declare t text;
begin
  foreach t in array array['candles', 'series_meta', 'symbol_universe'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;

-- One call returns a whole series as [[ts,o,h,l,c,v], ...]. A json scalar is not cut
-- by PostgREST's 1000-row page limit, so 10 years of daily bars is one round trip.
-- p_limit = only the newest N bars (the watchlist needs 30, not 10 years).
create or replace function public.cache_candles(p_symbol text, p_interval text, p_limit integer default null)
returns json
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(json_agg(json_build_array(t.ts, t.open, t.high, t.low, t.close, t.volume) order by t.ts), '[]'::json)
  from (
    select c.ts, c.open, c.high, c.low, c.close, c.volume
    from public.candles c
    where c.symbol = p_symbol and c."interval" = p_interval
    order by c.ts desc
    limit p_limit
  ) t;
$$;

create or replace function public.cache_universe()
returns json
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(json_agg(json_build_array(u.symbol, u.name, u.market, u.ticker, u.currency)), '[]'::json)
  from public.symbol_universe u;
$$;

revoke execute on function public.cache_candles(text, text, integer) from public, anon, authenticated;
revoke execute on function public.cache_universe() from public, anon, authenticated;
grant execute on function public.cache_candles(text, text, integer) to service_role;
grant execute on function public.cache_universe() to service_role;

-- Make the Data API see the new tables and functions right away.
notify pgrst, 'reload schema';
