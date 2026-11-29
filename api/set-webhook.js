module.exports = async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).send("Method not allowed");
  const setupSecret = process.env.SETUP_SECRET;
  const suppliedSecret = String(req.query.secret || "");
  if (!setupSecret || suppliedSecret.length !== setupSecret.length || suppliedSecret !== setupSecret) {
    return res.status(403).json({ error: "Forbidden" });
  }
  const token = process.env.BOT_TOKEN;
  const baseUrl = process.env.STORE_URL || (process.env.VERCEL_URL ? "https://" + process.env.VERCEL_URL : "");
  if (!token || !baseUrl) return res.status(503).json({ error: "Set BOT_TOKEN and STORE_URL first." });
  const payload = { url: baseUrl.replace(/\/$/, "") + "/api/telegram" };
  if (process.env.TELEGRAM_WEBHOOK_SECRET) payload.secret_token = process.env.TELEGRAM_WEBHOOK_SECRET;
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