const crypto = require("crypto");

function matchesSecret(supplied, expected) {
  const a = Buffer.from(String(supplied || ""));
  const b = Buffer.from(String(expected || ""));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function telegram(token, method, payload) {
  const response = await fetch("https://api.telegram.org/bot" + token + "/" + method, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload || {})
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) {
    throw new Error(result.description || "Telegram API request failed.");
  }
  return result.result;
}

module.exports = async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).send("Method not allowed");

  const setupSecret = process.env.SETUP_SECRET;
  const suppliedSecret = String(req.query.secret || "");
  if (!setupSecret || !matchesSecret(suppliedSecret, setupSecret)) {
    return res.status(403).json({ error: "Forbidden" });
  }

  const token = process.env.BOT_TOKEN;
  const baseUrl = process.env.STORE_URL ||
    (process.env.VERCEL_URL ? "https://" + process.env.VERCEL_URL : "");
  const webhookSecret = String(process.env.TELEGRAM_WEBHOOK_SECRET || "");

  if (!token || !baseUrl) {
    return res.status(503).json({ error: "Set BOT_TOKEN and STORE_URL first." });
  }
  if (!/^[A-Za-z0-9_-]{16,256}$/.test(webhookSecret)) {
    return res.status(503).json({
      error: "Set TELEGRAM_WEBHOOK_SECRET to a random 16–256 character value before enabling the bot."
    });
  }

  const payload = {
    url: baseUrl.replace(/\/$/, "") + "/api/telegram",
    secret_token: webhookSecret,
    allowed_updates: ["message", "callback_query"]
  };

  try {
    const webhook = await telegram(token, "setWebhook", payload);
    const commands = await telegram(token, "setMyCommands", {
      commands: [
        { command: "start", description: "Open the BRIZZ STORE menu" },
        { command: "shop", description: "Shop and place an order in Telegram" },
        { command: "catalog", description: "Browse products and prices" },
        { command: "myorders", description: "View your BRIZZ STORE orders" },
        { command: "wallet", description: "View your linked wallet balance" },
        { command: "link", description: "Connect your website account" },
        { command: "support", description: "Contact BRIZZ STORE support" },
        { command: "help", description: "Show bot help" },
        { command: "id", description: "Show your Telegram chat ID" },
        { command: "orders", description: "Admin: review pending orders" },
        { command: "topups", description: "Admin: review wallet top-ups" }
      ]
    });
    const info = await telegram(token, "getWebhookInfo", {});
    return res.status(200).json({
      ok: true,
      webhookConfigured: Boolean(webhook),
      commandMenuConfigured: Boolean(commands),
      webhookInfo: {
        url: info.url,
        hasCustomCertificate: info.has_custom_certificate,
        pendingUpdateCount: info.pending_update_count,
        lastErrorDate: info.last_error_date || null,
        lastErrorMessage: info.last_error_message || null,
        maxConnections: info.max_connections || null,
        allowedUpdates: info.allowed_updates || []
      },
      message: "Webhook set and Telegram delivery status checked."
    });
  } catch (error) {
    console.error("BRIZZ Telegram setup/diagnostic failed:", error && error.message);
    return res.status(502).json({
      error: "Telegram setup or webhook diagnostic failed.",
      detail: error.message || "Unknown Telegram API error."
    });
  }
};
