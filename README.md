# BRIZZ STORE

Premium, mobile-first digital access storefront and Telegram order bot.

## What's included

- Responsive BRIZZ STORE website with search and Android / PC filters.
- Product and duration catalogue in catalog.json.
- Cart saved in the visitor's browser.
- Checkout form that recalculates prices on the server.
- Telegram notification to the store owner when an order is submitted.
- Optional persistent checkout-order records in Supabase when the service-role environment is configured.
- Telegram bot commands: /start, /catalog, /support, /help and /id.
- GitHub Actions checks JavaScript syntax and validates the catalogue on pushes and pull requests.
- No payment credentials or bot tokens are stored in the repository.

## Catalogue

The current catalogue uses the saved Prince Store product list as requested:
- BALA MODS
- ZRAX Non-Root
- BR MODS PC

The saved ZRAX prices were approximate (about NPR 124, NPR 233 and NPR 388), so the storefront rounds them to NPR 125, NPR 235 and NPR 390 to match the shop's preferred 0/5 price endings. Confirm those three prices before accepting orders. Review catalog.json for all current plans and prices.


## Deploy the website

1. Open Vercel and import the GitHub repository brizz-arch/Brizz-Shop.
2. Keep the project root at the repository root. No framework preset or build command is required.
3. Deploy. Vercel serves index.html and the API functions in the api folder.
4. Add the environment variables below in Vercel Project Settings, Environment Variables.
5. Redeploy after adding environment variables.

## Connect the Telegram bot

1. In Telegram, open @BotFather, create a bot and copy its token.
2. Add BOT_TOKEN to Vercel. Do not paste the token into source code or public chats.
3. Set STORE_URL to https://brizz-store.vercel.app.
4. Create a long random SETUP_SECRET and add it to Vercel.
5. Set TELEGRAM_WEBHOOK_SECRET to another random value (16–256 letters, numbers, underscores or hyphens).
6. Redeploy, then visit https://brizz-store.vercel.app/api/set-webhook?secret=YOUR-SETUP-SECRET once in a browser.
7. The response should confirm both the webhook and command menu are configured.
8. Open your bot, press Start and send /id. Add the returned private chat ID as ADMIN_CHAT_ID in Vercel, then redeploy.
9. Test /start, /catalog, /orders and /topups. Admin commands work only in the configured private admin chat.

## Required Vercel environment variables

- BOT_TOKEN
- ADMIN_CHAT_ID
- STORE_URL
- SETUP_SECRET
- TELEGRAM_WEBHOOK_SECRET
- OWNER_TELEGRAM_USER_ID (optional; defaults to the numeric private ADMIN_CHAT_ID when suitable)

## How orders work

The website does not collect money or claim automatic delivery. It validates the selected product and price on the server and creates an order reference. When SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are configured, it first saves the order in the private store_orders table, then sends the Telegram notification. If Telegram is temporarily unavailable after the database save, checkout still confirms the saved order and reports that the notification is delayed. Without the Supabase service-role settings, the legacy Telegram-only flow remains available.

The store_orders table is created by running supabase/schema.sql. Row-level security is enabled and anon/authenticated access is revoked; order creation uses the server-side service-role key only. Payment is confirmed manually by the store team. Keys are also delivered manually: an admin must paste the key/details on the order before it can be marked delivered. The customer sees saved delivery details in their authenticated Wallet order history when the order is linked to their account.

## Local preview

Use any static local server for the storefront. To test the serverless API locally, install the Vercel CLI and run npm start after setting the environment variables in a local .env file. Never commit .env files.

## Security notes

- Keep bot tokens and private credentials in Vercel environment variables only.
- Do not use a public group as ADMIN_CHAT_ID.
- Rotate credentials immediately if a bot token or setup secret is exposed.
- Payment processing is intentionally not implemented; confirm payments manually with the customer.

## Customer wallet

The customer wallet pages are available at `/wallet` and the restricted review page at `/admin`.

- Email/password sign-up and sign-in through Supabase Auth.
- Wallet balance and transaction history.
- Top-up requests from NPR 50 to NPR 50,000, including preset buttons for NPR 500, 1,000, 1,500 and 2,000.
- Customer uploads a JPG, PNG or WEBP receipt (up to 5 MB) to private Supabase Storage.
- Customers can choose Wallet balance at storefront checkout. The authenticated API validates the server-side catalogue, then atomically debits the balance, creates a paid order and records a purchase transaction.
- Signed-in customers can view their wallet-funded order history.
- Cancelling a wallet-funded order from the admin dashboard atomically credits a refund and records a refund transaction.
- Deposits stay pending until the configured admin verifies the payment and approves them.
- Admin approval credits the wallet through a database function designed to prevent double approval.
- No withdrawals are offered.
- Store owner receives a Telegram alert when configured.

### Required setup before using the wallet

1. Use the connected BRIZZ STORE Supabase project. Its full schema and follow-up security migrations have already been applied and verified. If you choose a different Supabase project, run the latest full `supabase/schema.sql` file from this repository there. It creates the wallet tables, row-level security, private `wallet-proofs` storage bucket and upload/read policies.
3. In Supabase Authentication, enable Email and Password sign-in. Create your owner account. Configure email confirmation to suit your launch process.
4. Add these server-side environment variables in Vercel:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY` (private; never expose in browser code)
   - `ADMIN_EMAILS` (the exact email address used by the store admin account)
   - For persistent checkout orders, the same `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are used by the order API.
5. Add the payment details you want customers to see:
   - `ESEWA_ID`, `ESEWA_NAME`
   - `KHALTI_ID`, `KHALTI_NAME`
   - `BANK_NAME`, `BANK_ACCOUNT_NAME`, `BANK_ACCOUNT_NUMBER`
   - `PAYMENT_QR_IMAGE_URL` (a public HTTPS image URL, optional)
   - `PAYMENT_INSTRUCTIONS` (optional extra guidance)
6. Keep `BOT_TOKEN` and `ADMIN_CHAT_ID` configured to receive top-up alerts. Redeploy Vercel after adding or changing environment variables.
7. Sign in at `/admin` with the owner account. Review the receipt and check the payment has actually arrived before approving.

### Current limits / not yet launch-ready

- The wallet backend and customer/admin interfaces are committed. The connected Supabase database migrations are applied and verified; the website is **not live until Vercel environment variables are configured and a deployment is verified**.
- Wallet checkout is connected to atomic wallet debit and order creation. Automatic key delivery is still unavailable until the real supplier API and fulfilment workflow are configured; do not promise instant key delivery yet.
- **Current fulfilment is manual:** the admin reviews payment, obtains the key from the supplier, then pastes the key or delivery instructions into the order and selects “Save key & mark delivered”. No supplier API or automatic key delivery is used. For account-linked wallet orders, the customer can view the saved delivery in Wallet → Wallet & History. For guest orders, contact the customer using the order contact details. Keep supplier keys private and never commit supplier credentials.
- The payment QR and receiving account values are intentionally left blank until the owner supplies the correct payment details.

## Local development

Use Node.js 18 or later. Install the Vercel CLI and run `npm start` after configuring local environment variables. Never commit a real `.env` file.

## Security

- Never commit bot tokens, Supabase service-role keys, supplier API secrets or payment account credentials.
- Supabase service-role access is restricted to serverless functions.
- Customers can read their own wallet and upload/read only their own private receipt files.
- Verify every payment in the receiving account before approving. A screenshot alone is not proof that funds arrived.


## Customer accounts, referrals and reseller programme

- The customer account sidebar at `/wallet` includes Overview, Profile, Wallet & History, Referrals, Leaderboard, Become a Reseller, sound toggle and Sign out.
- Customers can sign in with email/password or Google. To enable Google, open Supabase Authentication → Providers → Google, enable it, enter the Google OAuth Client ID and Secret, and add the Supabase callback URL shown by the dashboard to the Google OAuth authorised redirect URIs. Add your deployed `/wallet` URL to Supabase Authentication → URL Configuration → Redirect URLs.
- The first time a customer account is created, a random `BRZ` referral code is generated and saved permanently. Referral links carry a signed signup intent; a referral is recorded only when a genuinely new email or Google account is created, never when an existing account logs in.
- The leaderboard shows display names, verified purchase totals and referral counts. It does not expose customer email addresses.
- Reseller applications cost NPR 1,000 and are charged from the customer's wallet. The application remains pending until an admin approves it in Admin → Resellers. If rejected, the NPR 1,000 fee is automatically refunded.
- Approved resellers receive a default 10% discount on wallet checkout. Configure `RESELLER_DISCOUNT_PERCENT` in Vercel to change it (allowed range 1–30%). Reseller discounts require Wallet balance checkout so the server can verify the customer's reseller status and calculate the price.
- Run the latest full `supabase/schema.sql` in Supabase SQL Editor to create the profile, referral, leaderboard and reseller functions/tables. Existing accounts receive a referral code the first time they open their account after the schema update.
- Google sign-in requires the Google provider to be enabled in Supabase; the code alone cannot enable Google OAuth in your Supabase project.


### Manual key fulfilment (current mode)

1. Review the order and confirm payment manually.
2. Move the order to Processing after sourcing the key.
3. Paste the key or delivery instructions into the manual fulfilment box in Admin → Customer orders.
4. Select “Save key & mark delivered”. The server rejects delivery status updates without fulfilment content.
5. Account-linked customers see the saved key in Wallet → Wallet & History. For guest orders, send the key directly to the contact recorded on the order.

There is no supplier API integration or automatic key generation/delivery in this version.


## Telegram admin review controls

After the Telegram webhook is configured, the private store-admin chat can use:

- `/orders` or `/pending` — list up to 10 unpaid website orders.
- `/topups` — list up to 10 pending wallet top-ups.
- New order alerts include a **I verified the payment** button when the order was saved in Supabase.
- Top-up alerts include **Approve & credit** and **Reject** buttons. Open the Admin page and inspect the private receipt before approving.
- These buttons work only in the chat configured by `ADMIN_CHAT_ID`. The webhook rejects updates unless `TELEGRAM_WEBHOOK_SECRET` is configured and matches Telegram's secret header.
- Approval is a manual action. Never press it based only on a screenshot; first confirm the money arrived in the actual receiving account.
- Optional `ADMIN_USER_ID` may be set to the store owner's Supabase Auth UUID so Telegram top-up reviews are attributed in `reviewed_by`. If omitted, the review still works but that audit field remains empty.

To reconnect the webhook after changing the token, URL or secret, visit the protected `/api/set-webhook?secret=...` setup endpoint again. Keep the setup secret private and rotate it if exposed.

## Shop directly inside Telegram (or use the website)

Customers can order either way. Telegram and the website share the same catalogue, store_orders records, customer wallet and manual fulfilment workflow.

- /start opens the Telegram shop menu; /shop or /catalog lists the same product plans and prices used by the website.
- The bot guides the customer through product, duration, quantity, contact details and required product details (including the Free Fire Player ID).
- Telegram orders are saved to the existing store_orders table. Manual-payment orders stay pending until the admin verifies the funds. A payment screenshot sent to the bot is forwarded to the private admin chat for review; screenshots alone never approve payment.
- Linked customers can choose their existing wallet balance in Telegram. The database function checks the Telegram-account link, locks and debits the wallet, creates the order and records the purchase in one transaction. Approved reseller discounts match the website rules and do not apply to game top-ups.
- /myorders shows Telegram orders and, for linked accounts, website orders and manually delivered keys. /wallet shows a linked wallet balance. Admin status changes and manual key delivery are sent to the linked Telegram chat when available.
- To link: sign in to the website, open Dashboard → Profile → Connect your Telegram, generate the one-time code, send /link to the bot, and paste the code. It expires after 10 minutes and can only be used once. Linking is optional; unlinked customers can still shop in Telegram using manual payment.
- Wallet top-ups and receipt submission stay on the website for now. Top-ups are always manually verified. Product keys are also delivered manually from the Admin dashboard until a real supplier API is configured.

The Telegram linking tables and two service-role-only database functions are included at the end of supabase/schema.sql. Their tables have RLS enabled with no customer-facing policies; all access is through server-side functions using the service-role key.


## Telegram reliability deployment notes

The Telegram webhook uses database processing leases with unique lease tokens. Apply the newest migration in order, before deploying the matching webhook code:

1. Confirm 20261214000000_telegram_update_leases.sql is applied.
2. Run supabase/migrations/20261214181000_telegram_lease_tokens_and_checkout_idempotency.sql through the connected Supabase project's migration process.
3. Deploy the matching application branch only after the migration succeeds.
4. Verify duplicate delivery, active-lease retry, expired-lease recovery, Telegram wallet/manual checkout, website wallet/manual checkout, duplicate wallet top-up receipt submission, coupon reservation replay and receipt forwarding in a staging/test account before accepting live orders.

The migration fixes the legacy processed_at NOT NULL conflict, fences stale workers with lease tokens, and adds unique Telegram checkout keys so repeated payment callbacks cannot create a second wallet debit. It also stores Telegram receipt file references on the order so a failed admin-forwarding attempt can resume.

Set OWNER_TELEGRAM_USER_ID only to the actual private owner user ID. Admin bot commands and approval buttons require a matching one-to-one private chat and sender ID; group chats are not accepted for admin actions. Never paste bot tokens or Supabase service-role keys into GitHub or chat.


### Checkout retries

Website order, wallet checkout and wallet top-up requests send a random `Idempotency-Key`. The browser persists only the key and a payload fingerprint (not the receipt image or payment credentials). The database stores unique idempotency keys on orders and top-up requests. A retry of the same request returns the original record rather than creating a second order, wallet debit or pending top-up.

Coupon reservations are also idempotent by order reference. Releasing a high-value confirmation reservation permits the same checkout to reserve it again; re-submitting an already reserved order returns its original discount rather than consuming another use.
