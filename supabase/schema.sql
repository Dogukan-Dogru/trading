-- Piyasa Takip: per-user data tables.
-- Run once in Supabase: Dashboard → SQL Editor → New query → paste this file → Run.
-- Safe to re-run: tables and policies are only created when missing.
--
-- Every table carries user_id (defaults to the signed-in user) and has row-level
-- security, so each account can only read and write its own rows. The backend's
-- alert worker uses the secret key, which bypasses RLS, to evaluate everyone's alerts.

create table if not exists public.watchlist (
  user_id  uuid not null default auth.uid() references auth.users(id) on delete cascade,
  symbol   text not null,
  position integer not null default 0,
  primary key (user_id, symbol)
);

create table if not exists public.settings (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  key     text not null,
  value   jsonb,
  primary key (user_id, key)
);

create table if not exists public.drawings (
  id         bigint generated always as identity primary key,
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  symbol     text not null,
  unit       text not null,
  data       jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists drawings_user_symbol on public.drawings (user_id, symbol, unit);

create table if not exists public.positions (
  id      bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  symbol  text not null,
  qty     double precision not null,
  cost    double precision not null,   -- unit cost in the symbol's native currency
  date    date not null,               -- purchase date
  note    text not null default ''
);
create index if not exists positions_user on public.positions (user_id);

create table if not exists public.events (
  id      bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date    date not null,
  title   text not null,
  note    text not null default ''
);
create index if not exists events_user on public.events (user_id);

create table if not exists public.alerts (
  id           bigint generated always as identity primary key,
  user_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  symbol       text not null,
  kind         text not null,
  params       jsonb not null default '{}'::jsonb,
  note         text not null default '',
  active       boolean not null default true,
  created      double precision not null default extract(epoch from now()),
  triggered_at double precision,
  last_state   integer,
  last_value   double precision
);
create index if not exists alerts_user on public.alerts (user_id);
create index if not exists alerts_active on public.alerts (active) where active;

-- Row-level security: one "own rows only" policy per table.
do $$
declare t text;
begin
  foreach t in array array['watchlist', 'settings', 'drawings', 'positions', 'events', 'alerts'] loop
    execute format('alter table public.%I enable row level security', t);
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = 'own rows') then
      execute format(
        'create policy "own rows" on public.%I for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t);
    end if;
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated, service_role', t);
  end loop;
end $$;
