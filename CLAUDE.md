# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Personal market tracker for BIST, NASDAQ, FX and precious metals with TradingView-style charts. The UI text and the README are in Turkish; keep new user-facing strings in Turkish. The original requirements (phases 1–3) are in `ki_isel_piyasa_takip_uygulamas_gereksinim_raporu.md`.

## Commands

```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements.txt
.\.venv\Scripts\python -m uvicorn backend.app:app --port 8000      # http://localhost:8000
```

- `.claude/launch.json` defines the preview server `piyasa-takip` (same command). It has no `--reload`, so restart it after backend changes.
- Frontend changes only need a browser reload.
- There is no build step, linter or test suite. To check syntax:
  - `node --check public/<file>.js`
  - `.venv/Scripts/python -c "import backend.app"`
- Verify behaviour in the browser.

## Architecture

**Backend:** FastAPI in `backend/`. `app.py` holds the REST API, the `/ws` WebSocket, a background worker and the static mount of `public/` (Vercel serves `public/` from its CDN).

- **Market data (`data.py`):**
  - Fetched from yfinance and cached through `cache.py`: SQLite (`data/market.db`, WAL mode, via `db.py`) by default, or the Supabase tables in `supabase/cache.sql` (secret key only, RPC `cache_candles` returns a whole series as one JSON value) when `CACHE_BACKEND=supabase` or `VERCEL` is set. Never call `db.py` for candles directly. Timestamps are UTC epoch seconds; daily-and-above bars sit at 00:00 UTC of their trading date.
  - Per-interval TTLs: one full backfill, then incremental refreshes, gated by `market.is_open()`.
  - 4h, 1w and 1mo bars are resampled from raw intervals.
  - Derived series: `GRAMALTIN` = GC=F / 31.1035 × USDTRY.
  - Unit conversion (TRY ↔ USD ↔ XAU) is done server-side in `candles_frame(symbol, interval, unit)`.
  - Source health (`source.py`): every Yahoo call reports to it. Failures are classified as `rate_limit`, `blocked`, `down`, `network` or `error`; a symbol with no data is not a failure. It sets `yf.config.debug.hide_exceptions = False` so failures raise instead of returning empty frames. The health dict goes out on `/api/candles` (`source`), `/api/source` and a `{"type":"source"}` WebSocket message each cycle. The frontend shows a Turkish popup (`#src-dialog`), a "Veri gecikmeli" badge and a toast on recovery.
  - Symbols: the curated `catalog.SYMBOLS` (44, Turkish names) plus every BIST and NASDAQ stock from Yahoo's screener (`universe.py`), cached via `cache.py` and refreshed weekly (`ensure_universe()` in `app.py` loads it lazily per process). Always resolve through `catalog.get()`.
- **Per-user data (`store.py`), two modes chosen from `.env` at startup:**
  - **local:** `SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY` are empty. There is no login and data lives in the SQLite tables (`LocalStore` → `db.py`).
  - **supabase:** the browser signs in with supabase-js (`public/auth.js`) and sends `Authorization: Bearer <access token>`.
    - `user_store` (a FastAPI dependency in `app.py`) verifies the token via `/auth/v1/user` (cached 5 min). It builds a `SupabaseStore` that calls PostgREST with the user's token, so row-level security (RLS) enforces isolation.
    - The schema is `supabase/schema.sql`, run by hand in the SQL Editor. Setup steps are in `SUPABASE_SETUP.md`.
  - API endpoints take `st=Store` and must go through the store, never `db.py` directly, for user data. Candles are shared, not per user (see `cache.py`).
  - The background worker uses `store.Admin` (the secret key, which bypasses RLS) to read every user's watchlists, positions and active alerts.
- **Worker loop (`app.worker`, every 60 s):**
  1. Refresh daily bars for the union of all symbols.
  2. Push each connected socket its own user's watchlist snapshot.
  3. Run `alerts.check_all`.
  - Fired alerts go only to the owner's sockets and Telegram chat. The bot token is server-wide in `.env`; each user's chat ID is the `telegram_chat_id` setting.
  - WebSocket auth is the first message `{"type":"auth","token":...}`. Tokens are kept out of URLs.
- **Serverless mode (Vercel, `cache.serverless()`):** no lifespan work, no worker, no WebSocket, no writable disk. `/api/config` returns `realtime: "poll"` and the browser calls `/api/live` every 60 s, which refreshes that user's symbols, runs `alerts.check_user` with their own store, and returns watchlist + fired alerts + source health. `/api/cron/daily` (Vercel Cron, `Authorization: Bearer $CRON_SECRET`) refreshes the symbol list. Config: `pyproject.toml` (`[tool.vercel] entrypoint`, keep its dependencies in sync with `requirements.txt`), `vercel.json` (region, cron), `.vercelignore`. Steps for the user are in `VERCEL_SETUP.md`.
- **Alerts:** crossing alerts store a baseline `last_state` at creation, so they don't fire immediately. They are one-shot and need re-arming. `backend/indicators.py` mirrors the JS SMA/EMA/RSI math (SMA-seeded EMA, Wilder RSI); keep the two in sync.

**Frontend (`public/`):** vanilla ES modules with no bundler. Lightweight Charts v5.3.0 and supabase-js (pinned version) load from unpkg.

- **Cache-busting:**
  - Modules import each other with `?v=N` query strings. Bump the number across `index.html`, `app.js` and `chartpanel.js` whenever a module changes.
  - The server also sends `Cache-Control: no-cache` for non-API paths.
  - `app.py` forces `.js` → `text/javascript`, because the Windows registry may serve `text/plain`.
- **`app.js`:**
  - Shell: views (chart / portfolio / news), 1/2/4 split layout, toolbars, watchlist, live updates (`connect()` WebSocket or `startPolling()`, both feeding `onWatchlistUpdate` / `onAlertFired` / `onSource`), the right-click menu and the shared `api()` helper (adds the auth header).
  - The active panel receives the toolbar, drawing and alert actions.
  - UI layout state is per device in localStorage (`pt-state`, `pt-draw`); everything else is server-side per user.
- **`chartpanel.js`:** one `ChartPanel` per grid cell.
  - Intraday times are shifted to local time (`shift`/`unshift`); drawings store real UTC.
  - `load(fit)` does a full render or a trailing-bar live update that keeps the user's zoom.
  - `resetView()` turns autoscale back on and shows the last ~150 bars. It runs on every symbol switch, and on Alt+R or the right-click menu.
- **`drawings.js`:**
  - `DrawingLayer` is a series primitive that maps times to x through logical bar indices, so drawings survive interval changes and can extend into the future. `_geom()` holds the per-type geometry: lines, fib, rect, long/short positions with outcome replay over the bars, and measure/ruler.
  - `DrawingController` handles all gestures as DOM pointer events in the capture phase. It deliberately doesn't use chart click events, which drop the second click.
  - Drawings are saved per (symbol, unit); the backend whitelist is `DRAWING_TYPES` in `app.py`, so new tool types must be added there too.
  - `drawPrefs` (magnet / stay / lock / hide) is shared by all panels.
- `alerts.js`, `portfolio.js` and `news.js` are self-contained view classes that receive `api`.
- **Symbol search:** `symbolpicker.js` adds the dropdown to every input with `data-symbols`. Picking a symbol fires `change` on that input.
- **Theme:** Hallmark *Console* (`tokens.css`, `base.css`, stamp at the top of `style.css`). Every colour goes through a CSS token. Canvas code (charts, drawings, sparklines) reads the tokens through `theme.js` `tok()`, so no hex values go in JS. Icons are SVGs from `icons.js`; don't use emoji.
- **PWA:** `sw.js` caches same-origin and API GETs network-first (never `/ws` or `/api/live`). Sign-out clears all caches.

## Conventions and gotchas

- `.env` holds Supabase and Telegram secrets and is git-ignored; `.env.example` documents the keys. `SUPABASE_SECRET_KEY` must never reach the browser; `/api/config` only exposes the URL and the publishable key.
- This project has its own git repository with remote `https://github.com/Dogukan-Dogru/trading.git` (separate from the enclosing home folder repo).
- Project skills from `supabase/agent-skills` are in `.claude/skills/` (tracked by `skills-lock.json`). Use them for Supabase schema, RLS or auth work.
