# Setting up accounts with Supabase

Without Supabase the app runs in **local mode**: no login, one user, data in `data/market.db`.
Follow these steps once to switch on accounts. After that, each person signs in and gets
their own drawings, positions, alerts, watchlist, portfolio and indicator settings, all stored
in Supabase (a hosted Postgres database). Takes about 10 minutes. The free plan is enough.

## 1. Create the project

1. Go to <https://supabase.com> → **Start your project**. Sign up with GitHub or e-mail.
2. Click **New project**.
   - **Name:** e.g. `piyasa-takip`
   - **Database password:** click *Generate* and save it in your password manager.
     The app doesn't need it, but you'll want it if you ever connect directly to the database.
   - **Region:** pick the closest one, e.g. *Central EU (Frankfurt)*.
   - Leave the Data API / security options at their defaults.
3. Wait 1–2 minutes until the project is ready.

## 2. Create the tables

1. In the left menu open **SQL Editor** → **New query**.
2. Open [`supabase/schema.sql`](supabase/schema.sql) from this project, copy everything, paste it in, and click **Run**.
3. You should see *Success. No rows returned*. Under **Table Editor** you'll now see
   `watchlist`, `settings`, `drawings`, `positions`, `events` and `alerts`, each marked with an *RLS enabled* badge.

RLS (row-level security) is what keeps accounts apart: the database itself refuses to return
another user's rows, even if the app had a bug.

## 3. Configure sign-in

Open **Authentication** → **URL Configuration**:

- **Site URL:** `http://localhost:8000`
- **Redirect URLs:** add `http://localhost:8000` (and later your phone/LAN or HTTPS address, if you use one).

These are where the confirmation and password-reset e-mails send people back to.

Under **Authentication** → **Sign In / Providers**, *Email* is on by default.
"Confirm email" is also on by default: new users must click a link in their inbox before they can sign in.
Supabase's built-in mailer is limited to a few e-mails per hour, which is fine for personal use.

## 4. Copy the keys into `.env`

Open **Project Settings** (gear icon) → **API Keys**. You need three values:

| `.env` line | Where to find it | Secret? |
|---|---|---|
| `SUPABASE_URL` | **Project Settings → Data API → Project URL** (looks like `https://abcd1234.supabase.co`) | no |
| `SUPABASE_PUBLISHABLE_KEY` | **Publishable key** (`sb_publishable_…`), or under *Legacy API keys* the `anon` key | no, public by design |
| `SUPABASE_SECRET_KEY` | **Secret keys** → create or reveal one (`sb_secret_…`), or the legacy `service_role` key | **yes** |

Edit `.env` in the project folder (next to `requirements.txt`) so it contains:

```
SUPABASE_URL=https://abcd1234.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
SUPABASE_SECRET_KEY=sb_secret_...
```

`.env.example` shows the full file. The `SUPABASE_CHAT_ID` line currently in your `.env` isn't used and can be deleted.

**Keep the secret key private.** It bypasses RLS. The backend uses it only to check every user's
alerts in the background. Don't paste it into chat, the browser, or a commit (`.env` is already in `.gitignore`).

## 5. Restart and sign in

Stop the server and start it again:

```powershell
.venv\Scripts\python -m uvicorn backend.app:app --port 8000
```

Open <http://localhost:8000>. You'll see the login screen.

1. Click **Hesap oluştur**, enter your e-mail and a password (6+ characters) and click **Kayıt ol**.
2. Click the link in the confirmation e-mail. It opens the app and signs you in.
3. Your e-mail and a **Çıkış** button now appear at the top right.

New accounts start with the default watchlist. Your current local data (drawings, alerts and
so on in `data/market.db`) is **not** copied into the account automatically. Ask if you want an import.

## 6. Telegram (optional)

The bot is shared by the whole server, but each user gets alerts in their own chat:

1. Create a bot with **@BotFather** in Telegram and put its token in `.env` as `TELEGRAM_BOT_TOKEN=…`, then restart.
2. Each user sends `/start` to the bot, then gets their chat ID from **@userinfobot**.
3. In the app: **Alarmlar** tab → enter the chat ID → **kaydet** → **test et**.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Still no login screen | `.env` isn't being read, or `SUPABASE_URL`/`SUPABASE_PUBLISHABLE_KEY` is empty. Restart the server after editing. |
| "E-posta veya şifre hatalı" | Wrong password, or the account doesn't exist yet. |
| "E-posta adresiniz henüz onaylanmadı" | Click the link in the confirmation e-mail (check spam). |
| Confirmation link opens `localhost:3000` | Set the Site URL in step 3. |
| "email rate limit exceeded" | Supabase's built-in mailer sends only a few e-mails per hour. Use the first confirmation e-mail, wait an hour, or turn off **Confirm email** (Authentication → Sign In / Providers) for a personal app. |
| Server log: `worker cycle skipped: SUPABASE_SECRET_KEY eksik` | Add the secret key. Without it, live price updates and alerts stop. |
| Server log: `supabase GET drawings -> 404` | The SQL in step 2 wasn't run (or failed). Run it again; it's safe to repeat. |
| Server log: `-> 401` or `-> 403` | Wrong key in `.env`. The publishable key goes in `SUPABASE_PUBLISHABLE_KEY`, the secret key in `SUPABASE_SECRET_KEY`. |
