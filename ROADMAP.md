# BRIZZ STORE Improvement Roadmap

This roadmap tracks the customer-first improvements requested for BRIZZ STORE. Features are developed in isolated branches and must be reviewed and tested before production rollout.

## Product principles

- Customer clarity comes first: customers should understand their order, payment-review state, and support response.
- Protect store margin: no automatic free balance, free keys, or discounts that make an order unprofitable.
- Payments remain manually verified. Key fulfilment remains manual until real supplier credentials and a tested supplier integration exist.
- Wallet balances remain deposit-only. No withdrawals are introduced by this roadmap.
- Customer data stays private. Admin-only actions are authenticated and auditable.
- No production schema migration, webhook change, secret change, or deployment is implied by code-only branches.

## Phase 1 — Customer experience and trust

| Feature | Status | Notes |
| --- | --- | --- |
| Support Center | In progress on `feat/shared-support-center-roadmap` | Shared website + Telegram tickets, private threads, admin inbox, status transitions, rate limits, and Telegram alerts. Migration and staging validation are still required. |
| Live Order Tracking | Existing draft PR #10 | Customer timeline and Telegram `/myorders` progress are already drafted. It is stacked on reliability PR #9. |
| Notification Center | Planned | In-app notifications for order and support updates; read/unread state and user ownership. |
| Smart Search | Planned enhancement | Improve the existing catalogue search with synonyms, category/duration filters, and helpful empty states. |
| Multi-language | Planned | English first, Nepali translation with a persistent language preference. |
| Wishlist | Existing open PR #8 | Saved products and catalogue sorting are drafted. The current saved list is device-local, not account-synced. |
| Product Reviews | Planned | Verified-purchase reviews only; moderation and anti-spam controls before publishing. |

## Phase 2 — Store operations

| Feature | Status | Notes |
| --- | --- | --- |
| Customer Management | Planned | Customer profile, linked Telegram account, order history, ticket history, and account-level support context. |
| Inventory Management | Planned | Manual stock/key counts first; never imply a key is available when stock is unknown. |
| Admin Activity Logs | Planned | Record who changed order, wallet-review, coupon, inventory, and support states, with timestamps and before/after values. |
| Advanced Analytics | Planned | Sales, gross margin, product performance, repeat customers, reseller contribution, and conversion metrics. Exclude pending/unverified payments from confirmed revenue. |

## Phase 3 — Growth with margin controls

| Feature | Status | Notes |
| --- | --- | --- |
| Flash Deals | Planned | Time windows, stock limits, eligible products, and a minimum-margin check before activation. |
| Referral Leaderboard | Existing foundation | Referral and customer leaderboard functionality already exists; improve ranking and eligibility rules without introducing cash rewards by default. |
| Coupon Generator | Existing admin feature | Admin coupon creation already exists. Improve presets, targeting and usage reporting; coupon rules must preserve minimum margins. |
| Broadcast Center | Planned | Admin announcements to opted-in customers, delivery tracking, throttling, and an unsubscribe/notification preference. |
| Reseller Analytics | Planned | Reseller sales, order count, revenue and margin contribution; no exposure of other customers' private details. |

## Implementation sequence

1. Finish and review the shared Support Center, including database migration validation and website/Telegram ownership tests.
2. Review and merge the prerequisite reliability and order-tracking work in order (PR #9, then PR #10), then rebase/retest dependent work.
3. Review the existing Wishlist PR #8 and avoid duplicating its device-local saved-products functionality.
4. Build the Notification Center and Smart Search improvements.
5. Add multi-language support, then customer management and inventory foundations.
6. Add activity logs and advanced analytics.
7. Finish growth tools only after margin, abuse-prevention, and customer-consent rules are defined.

## Support Center rollout checklist

- Apply `supabase/migrations/20261220000000_shared_support_center.sql` to a staging database first.
- Verify website ticket creation, ticket ownership, linked Telegram access, admin replies, status transitions, Telegram retry deduplication, and message-rate limits.
- Confirm the admin Telegram chat and public store URL are configured privately in the deployment environment.
- Review the support inbox on mobile and desktop.
- Only after staging checks and review should a separate production rollout be planned.
