# BRIZZ Store Cloudflare preview Worker

This is an isolated preview scaffold. It does not replace the current Vercel app or production Telegram bot.

## What it does

- `GET /api/health`: reports whether the D1 binding and Telegram webhook secret are configured. It never returns secret values.
- `POST /api/telegram`: checks Telegram's secret-token header, validates the update ID, and records it once in D1.
- Duplicate update IDs are acknowledged without creating another row.
- It intentionally does not reply to customers or modify orders, wallets, payments, or delivery.

## Android-first setup

1. In Cloudflare, create a **new preview D1 database** named `brizz-store-preview`. Do not use the production Supabase database or any production database.
2. Open the database's **Migrations** tab and apply `migrations/0001_telegram_updates.sql`.
3. Copy the D1 database ID into `wrangler.toml`, replacing `REPLACE_WITH_PREVIEW_D1_DATABASE_ID`.
4. In a separate Cloudflare Worker named `brizz-store-preview`, add the secret `TELEGRAM_WEBHOOK_SECRET`. Use a fresh random value (16–256 characters, letters/numbers/underscore/hyphen). Do not put it in GitHub.
5. Deploy this Worker only after the D1 binding is configured. This repo scaffold does not set a Telegram webhook and does not require a bot token yet.

## Verification

- Open `/api/health`: expect `ok: true`, `database: true`, and `telegramSecretConfigured: true`.
- A GET to `/api/telegram` should return HTTP 405.
- A POST without the Telegram secret header should return HTTP 401.
- A valid signed test update with an integer `update_id` should return `accepted: true`.
- Repeating that same update should return `duplicate: true`.

Do not connect the live BRIZZ bot to this preview endpoint. A separate test bot is required for end-to-end Telegram tests.
