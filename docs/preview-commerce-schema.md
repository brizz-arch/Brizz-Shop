# BRIZZ Store preview commerce schema

This migration adds the first shared catalogue/order data model to the isolated Cloudflare D1 preview. It does not migrate or modify production Supabase/Vercel data.

## Apply

1. Create or use only the separate `brizz-store-preview` D1 database described in `docs/cloudflare-preview-worker.md`.
2. Apply `migrations/0002_catalog_orders.sql` after migration 0001.
3. Keep the production database untouched.

## Tables

- `products`: public catalogue fields and whole-NPR prices.
- `customers`: preview customer identity references.
- `orders` and `order_items`: order lifecycle and immutable product/price snapshots.
- `payment_submissions`: manual payment review; receipt is a private R2 object key only.
- `inventory_keys`: encrypted key material and delivery state. Never store plaintext keys.
- `admin_activity_logs`: traceable admin actions.

## Safety rules for the API layer

- Public routes may read active product fields only. Never return inventory rows, payment receipt object keys, review notes, or admin logs.
- Recalculate prices from `products` on the server; ignore client-submitted totals.
- Use prepared statements and D1 batch/transactions for order creation and stock reservation.
- Payment submissions stay pending until an authenticated admin approves them.
- Do not mark an order fulfilled or reveal a key until a separate authenticated admin delivery action succeeds.
- Encrypt key material before insertion using a secret stored as a Worker secret; never commit encryption keys.
- Authenticate admin actions server-side and write an audit log in the same database batch.
- This migration does not implement wallet balances, withdrawals, payment APIs, automatic delivery, or any production integration.

## Verification

After applying both migrations, inspect D1 and confirm these tables exist: `products`, `customers`, `orders`, `order_items`, `payment_submissions`, `inventory_keys`, and `admin_activity_logs`.
