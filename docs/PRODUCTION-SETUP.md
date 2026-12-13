# BRIZZ STORE production setup checklist

This project uses Vercel for the website/API and Supabase for authentication, database, and wallet proof storage. Keep the existing architecture; do not create a second database or deploy the Telegram bot as a separate server.

## 1. Vercel environment variables

Open the Vercel project settings and add the variables below to the **Production** environment. Add them to Preview/Development too only if those environments should use the same services.

### Supabase
- `SUPABASE_URL`: Supabase project URL.
- `SUPABASE_ANON_KEY`: Supabase anon/public key.
- `SUPABASE_SERVICE_ROLE_KEY`: Supabase service-role/secret key. Server-side only. Never put this in browser code, GitHub, screenshots, or chat.
- `ADMIN_EMAILS`: comma-separated exact email addresses allowed to use admin API routes.

### Telegram
- `BOT_TOKEN`: token issued by @BotFather. Secret.
- `ADMIN_CHAT_ID`: private admin Telegram chat ID.
- `STORE_URL`: canonical deployed website URL, without a trailing slash.
- `SETUP_SECRET`: long random secret used only to authorize the one-time webhook setup endpoint.
- `TELEGRAM_WEBHOOK_SECRET`: random 16–256 character value using only letters, digits, underscore, or hyphen. Telegram uses this to authenticate webhook requests.
- `OWNER_TELEGRAM_USER_ID` (optional numeric owner user ID; when omitted, the code uses a positive numeric private `ADMIN_CHAT_ID` if configured. Group chat IDs do not grant an owner bypass.)

### Payment instructions (public customer-facing values)
Set only after verifying the receiving accounts:
- `ESEWA_ID`, `ESEWA_NAME`
- `KHALTI_ID`, `KHALTI_NAME`
- `BANK_NAME`, `BANK_ACCOUNT_NAME`, `BANK_ACCOUNT_NUMBER`
- `PAYMENT_QR_IMAGE_URL`
- `PAYMENT_INSTRUCTIONS`

Do not add real payment details until the account owner has checked every value. These values are shown to customers.

## 2. Redeploy after changing environment variables

Vercel applies environment variables to new deployments. After saving the variables, redeploy the intended production commit. Do not paste secret values into build logs or commit them to the repository.

## 3. Verify the Telegram webhook

Only after the five Telegram variables above are set and the production deployment is ready, open this URL in a browser, replacing the placeholder with the actual SETUP_SECRET:

```
https://YOUR-STORE-URL/api/set-webhook?secret=YOUR_SETUP_SECRET
```

The endpoint calls Telegram's setWebhook, registers the bot command menu, and returns getWebhookInfo diagnostics. Treat the setup URL as a secret: do not share it or save it in a public post. If it returns 403, check SETUP_SECRET. If it returns 503, check the required Telegram variables. If it returns 502, inspect the returned Telegram error detail without exposing the bot token.

## 4. Safe functional test order

1. Open the store and create a test customer account.
2. Sign in and confirm the customer dashboard loads.
3. Test wallet top-up submission with a clearly marked test receipt; do not send real money.
4. Confirm the admin account can see the pending request.
5. Test an order using a non-paid/test product or a controlled test flow; do not mark a real order paid without verifying payment.
6. Send /start to the Telegram bot and check that the menu responds.
7. Confirm admin notifications go only to the configured private admin chat.

## 5. Current fulfilment policy

Payments are manually verified by the store admin. Key fulfilment remains manual until a real supplier API, documentation, and credentials are supplied and tested. Never invent supplier endpoints or automatically mark a payment as verified.

## 6. Google sign-in

Google sign-in is configured separately in Supabase Authentication provider settings and Google Cloud OAuth. Do not enable it until the authorized Google OAuth client ID and secret are available. Keep the client secret private.

## 7. Free-tier and cost notes

Vercel and Supabase have plan limits and may change their free-tier quotas. Monitor usage in both dashboards. A custom domain is optional; the existing Vercel subdomain can be used while setup and testing continue.
