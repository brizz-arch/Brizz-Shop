const crypto = require("crypto");

function matchesSecret(supplied, expected) {
  const a = Buffer.from(String(supplied || ""));
  const b = Buffer.from(String(expected || ""));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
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
    const response = await fetch("https://api.telegram.org/bot" + token + "/setWebhook", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const result = await response.json();
    return res.status(response.ok && result.ok ? 200 : 502).json(result);
  } catch (_) {
    return res.status(502).json({ error: "Could not contact Telegram." });
  }
};
