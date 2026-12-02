# Putting the app on Vercel

On Vercel the app runs without a server that stays up: each request starts the backend,
answers and stops. So it works a little differently from your PC:

| | On your PC | On Vercel |
|---|---|---|
| Live prices | WebSocket push every 60 s | The browser asks `/api/live` every 60 s |
| Alarms | Checked every minute, even with the site closed | Checked while the site is open in a tab |
| Price cache | `data/market.db` (SQLite) | Supabase tables from `supabase/cache.sql` |
| Symbol list | Refreshed weekly by a background task | Refreshed by a daily Vercel Cron call |

Accounts are required on Vercel (Supabase mode), so set up `SUPABASE_SETUP.md` first if
you haven't. The free Hobby plan is enough.

## 1. Create the cache tables in Supabase

1. Supabase Dashboard → **SQL Editor** → **New query**.
2. Paste everything from [`supabase/cache.sql`](supabase/cache.sql) and click **Run**.
3. **Table Editor** now shows `candles`, `series_meta` and `symbol_universe`, each with RLS
   enabled. They have no policies on purpose: only the backend (secret key) can use them.

## 2. Point the Vercel project at the app

If you still have the `vercel-test` project, reuse it; otherwise **Add New → Project** and
import the `trading` repository.

1. **Settings → Build and Deployment**
   - **Root Directory:** empty (the repository's top folder). Clear `vercel-test` if it's set.
   - **Framework Preset:** **FastAPI**.
2. **Settings → Environment Variables**: add these for *Production* (copy the values
   from your `.env`; never commit them):

   | Name | Value |
   |---|---|
   | `SUPABASE_URL` | same as in `.env` |
   | `SUPABASE_PUBLISHABLE_KEY` | same as in `.env` |
   | `SUPABASE_SECRET_KEY` | same as in `.env` (secret) |
   | `CRON_SECRET` | any long random string, e.g. from a password generator |
   | `TELEGRAM_BOT_TOKEN` | only if you set up Telegram |

3. **Deployments → ⋯ → Redeploy** (or push a commit).

`vercel.json` runs the backend in Frankfurt (`fra1`), next to a Supabase project in
Central EU, and schedules the daily cron call. If your Supabase project is in another
region, change `regions` to the nearest Vercel region.

## 3. Allow sign-in from the new address

Supabase only sends sign-in and password-reset links to addresses it knows.

1. Supabase Dashboard → **Authentication → URL Configuration**.
2. **Site URL:** your Vercel address, e.g. `https://trading-xxxx.vercel.app`.
3. **Redirect URLs:** add `https://trading-xxxx.vercel.app/**`. Keep
   `http://localhost:8000/**` so signing in on your PC still works.

## 4. Check it

1. Open the Vercel address and sign in.
   - The first visit takes a few seconds longer: the backend downloads the full BIST and
     NASDAQ symbol list into Supabase once.
   - The first chart of each symbol also takes a moment (10 years of history is fetched
     once, then served from the cache).
2. The status in the top-right corner should read **canlı**, and the watchlist prices update
   every minute.
3. If Yahoo ever refuses Vercel's servers, the app shows the *Veri kaynağı* popup; the
   charts keep showing the last cached prices.

## Limits worth knowing

- **Supabase free plan: 500 MB.** Daily bars are small; 1- and 5-minute bars of many
  symbols are what fill it. Check **Database → Usage** now and then.
- **Alarms only run while a tab is open.** With Telegram set up, an always-on check would
  need a scheduler that calls the site every minute (e.g. Supabase `pg_cron`); not set up yet.
