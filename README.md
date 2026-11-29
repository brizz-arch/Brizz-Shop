# BRIZZ STORE

Premium, mobile-first digital access storefront and Telegram order bot.

## What's included

- Responsive BRIZZ STORE website with search and Android / PC filters.
- Product and duration catalogue in catalog.json.
- Cart saved in the visitor's browser.
- Checkout form that recalculates prices on the server.
- Telegram notification to the store owner when an order is submitted.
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
3. Open your new bot, press Start, then send /id. Put the returned private chat ID into ADMIN_CHAT_ID in Vercel.
4. Set STORE_URL to the deployed website URL.
5. Create a long random SETUP_SECRET and add it to Vercel.
6. Set TELEGRAM_WEBHOOK_SECRET to another random value.
7. Redeploy, then visit this URL once in a browser, replacing the values with your own:
   https://YOUR-DOMAIN/api/set-webhook?secret=YOUR-SETUP-SECRET
8. The response should contain "ok": true. Test /start and /catalog in Telegram.

## Required Vercel environment variables

- BOT_TOKEN
- ADMIN_CHAT_ID
- STORE_URL
- SETUP_SECRET
- TELEGRAM_WEBHOOK_SECRET

## How orders work

The website does not collect money or claim automatic delivery. It validates the selected product and price on the server, creates an order reference, then sends the order details to the configured store-owner Telegram chat. The store team confirms payment and fulfilment directly with the customer.

Orders are not stored in a database in this initial release. Keep the Telegram order notifications as the order record, or add a database before relying on the site for higher-volume order management.

## Local preview

Use any static local server for the storefront. To test the serverless API locally, install the Vercel CLI and run npm start after setting the environment variables in a local .env file. Never commit .env files.

## Security notes

- Keep bot tokens and private credentials in Vercel environment variables only.
- Do not use a public group as ADMIN_CHAT_ID.
- Rotate credentials immediately if a bot token or setup secret is exposed.
- Payment processing is intentionally not implemented; confirm payments manually with the customer.
