const crypto = require("crypto");
const catalog = require("../catalog.json");

function send(res, status, data) {
  res.status(status).setHeader("Content-Type", "application/json; charset=utf-8").send(JSON.stringify(data));
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, function (character) {
    return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character];
  });
}
module.exports = async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });
  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch (_) { return send(res, 400, { error: "Invalid order data." }); }
  }
  if (!body || typeof body !== "object") return send(res, 400, { error: "Invalid order data." });
  const name = String(body.name || "").trim().slice(0, 60);
  const contact = String(body.contact || "").trim().slice(0, 80);
  const payment = String(body.payment || "").trim().slice(0, 40);
  const note = String(body.note || "").trim().slice(0, 300);
  if (name.length < 2 || contact.length < 3 || !payment) {
    return send(res, 400, { error: "Please enter your name, contact and payment preference." });
  }
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 12) {
    return send(res, 400, { error: "Your cart is empty or contains too many items." });
  }
  const items = [];
  let total = 0;
  for (const requested of body.items) {
    const product = catalog.products.find((entry) => entry.id === String(requested.productId || ""));
    const variant = product && product.variants.find((entry) => entry.id === String(requested.variantId || ""));
    const quantity = Number(requested.quantity);
    if (!product || !variant || !Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
      return send(res, 400, { error: "One of the selected plans is invalid. Please refresh your cart." });
    }
    total += variant.price * quantity;
    items.push({ product: product.name, plan: variant.label, price: variant.price, quantity: quantity });
  }
  const token = process.env.BOT_TOKEN;
  const adminChatId = process.env.ADMIN_CHAT_ID;
  if (!token || !adminChatId) {
    if (orderSaved) return send(res, 200, { ok: true, orderId: orderId, total: total, orderSaved: true, notificationSent: false });
    return send(res, 503, { error: "Order notifications are not configured yet. Please contact BRIZZ STORE on Telegram." });
  }
  const orderId = "BRZ-" + Date.now().toString(36).toUpperCase() + "-" + crypto.randomBytes(2).toString("hex").toUpperCase();
  const lines = items.map((item) => "• " + escapeHtml(item.product) + " — " + escapeHtml(item.plan) + " × " + item.quantity + " = NPR " + (item.price * item.quantity).toLocaleString("en-IN"));
  const text = [
    "<b>NEW BRIZZ STORE ORDER</b>",
    "<b>Reference:</b> " + escapeHtml(orderId),
    "<b>Customer:</b> " + escapeHtml(name),
    "<b>Contact:</b> " + escapeHtml(contact),
    "<b>Payment preference:</b> " + escapeHtml(payment),
    "",
    "<b>Items</b>",
    lines.join("\n"),
    "",
    "<b>Total: NPR " + total.toLocaleString("en-IN") + "</b>",
    note ? "<b>Note:</b> " + escapeHtml(note) : "",
    "",
    "<i>Payment is not collected by the website. Confirm details with the customer.</i>"
  ].filter(Boolean).join("\n");
  try {
    const telegramResponse = await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: adminChatId, text: text, parse_mode: "HTML", disable_web_page_preview: true })
    });
    const telegramResult = await telegramResponse.json();
    if (!telegramResponse.ok || !telegramResult.ok) {
      return send(res, 502, { error: "The store could not notify its order manager. Please contact support directly." });
    }
    return send(res, 200, { ok: true, orderId: orderId, total: total });
  } catch (_) {
    return send(res, 502, { error: "The order service is temporarily unavailable. Please contact support directly." });
  }
};