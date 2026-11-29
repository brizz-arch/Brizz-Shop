const catalog = require("../../catalog.json");

async function sendMessage(chatId, text, extra) {
  const token = process.env.BOT_TOKEN;
  if (!token) return;
  return fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(Object.assign({ chat_id: chatId, text: text, disable_web_page_preview: true }, extra || {}))
  });
}
module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).send("Method not allowed");
  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (expectedSecret && req.headers["x-telegram-bot-api-secret-token"] !== expectedSecret) {
    return res.status(401).send("Unauthorized");
  }
  const update = req.body || {};
  const message = update.message;
  const callback = update.callback_query;
  const chatId = message && message.chat && message.chat.id || callback && callback.message && callback.message.chat.id;
  if (!chatId) return res.status(200).send("OK");
  const rawText = message && message.text || "";
  const command = rawText.trim().split(/\s+/)[0].split("@")[0].toLowerCase();
  const firstName = message && message.from && message.from.first_name || "there";
  try {
    if (callback) {
      await sendMessage(chatId, "Thanks for reaching BRIZZ STORE. Use the store website to browse plans or contact support for help.");
    } else if (command === "/start") {
      const welcome = "Welcome to BRIZZ STORE, " + firstName + "! 🇳🇵\n\nBrowse digital access plans, check the price list or contact our support team.\n\nCommands:\n/catalog — View available plans\n/support — Contact support\n/id — Show your Telegram chat ID";
      await sendMessage(chatId, welcome, { reply_markup: { inline_keyboard: [[{ text: "Open BRIZZ STORE", url: process.env.STORE_URL || "https://t.me/BrizzXYeager" }], [{ text: "Contact support", url: "https://t.me/BrizzXYeager" }]] } });
    } else if (command === "/catalog") {
      const lines = catalog.products.map((product) => {
        const plans = product.variants.map((variant) => variant.label + ": NPR " + variant.price.toLocaleString("en-IN")).join(" | ");
        return product.name + "\n" + plans;
      });
      await sendMessage(chatId, "BRIZZ STORE — PRICE LIST\n\n" + lines.join("\n\n") + "\n\nTo place an order, use the store website or contact support.");
    } else if (command === "/support" || command === "/help") {
      await sendMessage(chatId, "Need help with a plan or order?\nContact BRIZZ STORE support: https://t.me/BrizzXYeager");
    } else if (command === "/id") {
      await sendMessage(chatId, "Your Telegram chat ID: " + chatId + "\nUse this as ADMIN_CHAT_ID in the website environment settings only if this is the store owner's private chat.");
    } else {
      await sendMessage(chatId, "Welcome to BRIZZ STORE. Use /catalog to view plans or /support to contact our team.");
    }
  } catch (_) {
    // Always acknowledge Telegram updates; transient messaging failures can be retried by the platform.
  }
  return res.status(200).send("OK");
};