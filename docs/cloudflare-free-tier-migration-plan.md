# BRIZZ STORE: Cloudflare migration plan

Status: proposal only. No Cloudflare account, DNS, production database, webhook, or deployment has been changed.

## Decision

Use a staged migration rather than rewriting the live Vercel/Supabase application in one step.

Target free-first layout:
- GitHub: source of truth and pull-request checks.
- Cloudflare Pages: static storefront and customer/admin UI, served from the GitHub repository.
- Cloudflare Worker: one API router for website actions and the Telegram webhook.
- Cloudflare D1: products, orders, payment-review state, delivery records, Telegram update idempotency, sessions, referrals/reseller records and audit events.
- Cloudflare R2: private payment-receipt objects, accessed only through authenticated Worker endpoints or short-lived signed URLs.
- Supabase Auth (temporary bridge): retain existing customer email/Google authentication while the Worker verifies Supabase JWTs. This avoids rewriting login, OAuth and account recovery at the same time.

Do not keep two writable copies of wallet balances or orders. During each migration stage, exactly one database is authoritative for each entity.

## Why this layout

The current repository is not a blank app: it already contains customer accounts, wallet, referrals, reseller flows, admin screens, order APIs, Telegram bot logic and a Supabase schema. Replacing the runtime and database simultaneously creates avoidable payment and order risk.

A separate Pages + Worker + D1 deployment gives a free subdomain such as PROJECT.pages.dev without buying a domain. Workers Free currently documents 100,000 requests/day and 10 ms CPU per request; D1 has separate daily read/write quotas. Re-check limits before launch:
- https://developers.cloudflare.com/workers/platform/limits/
- https://developers.cloudflare.com/workers/platform/pricing/
- https://developers.cloudflare.com/pages/platform/limits/

## Migration phases

### Phase 0 — preserve current system
1. Keep the current production deployment and Supabase database untouched.
2. Resolve and test the existing Telegram visibility/retry PRs before runtime migration.
3. Create a separate Cloudflare preview environment with its own D1 database and test bot token.
4. Never point the production Telegram webhook at a preview Worker.

### Phase 1 — static site preview
1. Connect the GitHub repository to Cloudflare Pages.
2. Use the repository root, no build command, and static output at the repository root.
3. Confirm the Pages preview serves the home page and assets.
4. Do not change the current public URL or Telegram webhook.

### Phase 2 — Worker API skeleton
1. Add a Worker entry point and /api/health.
2. Add /api/telegram with POST-only handling, secret-header validation, update ID validation and safe acknowledgement.
3. Store BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET as Worker secrets, never in Git.
4. Keep the preview bot separate from the live bot.
5. Test unauthorized requests, malformed updates, duplicate updates and retryable Telegram failures.

### Phase 3 — D1 schema and repository layer
Create D1 migrations for products/price variants; customers/auth subject mapping; orders/order items; payment submissions/admin review audit; restricted delivery payloads; wallet ledger/balances with transactional idempotency; Telegram update leases; referrals; reseller applications; and admin audit events.

Use integer NPR amounts. Keep payment verification manual. Do not add withdrawals. Do not automate key delivery until the real supplier API, credentials and delivery contract are provided.

### Phase 4 — connect services
1. Implement one shared order service called by website API and Telegram handlers.
2. Implement one shared admin authorization check for website and Telegram.
3. Verify Supabase JWTs during the temporary auth bridge.
4. Keep receipt uploads private.
5. Add idempotency keys to checkout, wallet debit, top-up approval, Telegram updates and delivery writes.
6. Test against synthetic data before copying any real customer records.

### Phase 5 — controlled cutover
1. Freeze writes briefly and take verified backups/exports.
2. Copy and reconcile product/order/customer references; never copy secrets.
3. Compare row counts, totals, wallet ledger sums and sample orders.
4. Switch one entity at a time to D1 as its sole writer.
5. Test website and Telegram flows with the test bot first.
6. Only after explicit owner approval, change the production domain/webhook and monitor failures.
7. Keep a rollback path and never run two live webhook consumers for the same bot.

## Acceptance checks
- Website and Telegram show the same catalogue and server-calculated prices.
- Repeated checkout cannot create a second order or wallet debit.
- Payment screenshots stay private and only admins can review them.
- Admin payment approval is recorded with actor and timestamp.
- An order cannot be marked delivered without delivery content.
- Customers can read only their own orders, wallet history and delivery.
- Telegram retries do not replay side effects.
- Admin commands require the configured private admin identity.
- Secrets never appear in Git history, browser bundles, logs or public API responses.

## Android-first workflow

Use GitHub mobile/web for edits and pull requests. Use Cloudflare dashboard for repository connection, preview D1 databases and secrets. Use GitHub Actions for syntax, unit and migration tests; no local Node installation on the phone is required.

## Current blocker

This proposal does not include a Worker implementation or D1 migration yet. The first code change should be a non-production Worker health-check scaffold on a separate branch, after the preview Cloudflare project and free-tier availability are confirmed. Until then, keep the current application unchanged.