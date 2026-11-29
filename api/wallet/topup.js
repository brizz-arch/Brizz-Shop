const crypto = require("crypto");
const { send, configReady, currentUser, db } = require("../_wallet");
module.exports = async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });
  if (!configReady()) return send(res, 503, { error: "Wallet setup is not complete yet." });
  try {
    const user = await currentUser(req);
    if (!user) return send(res, 401, { error: "Please sign in before requesting a top-up." });
    const amount = Number(req.body && req.body.amount);
    const method = String(req.body && req.body.payment_method || "").trim();
    const proofUrl = String(req.body && req.body.proof_url || "").trim();
    if (!Number.isSafeInteger(amount) || amount < 50 || amount > 50000) {
      return send(res, 400, { error: "Top-up amount must be between NPR 50 and NPR 50,000." });
    }
    if (!["eSewa", "Khalti", "QR / Bank transfer"].includes(method)) {
      return send(res, 400, { error: "Choose a supported payment method." });
    }
    if (!proofUrl || !/^https:\/\//i.test(proofUrl)) {
      return send(res, 400, { error: "Submit your payment proof before requesting approval." });
    }
    const reference = "BRZW-" + crypto.randomBytes(5).toString("hex").toUpperCase();
    const rows = await db("wallet_transactions", {
      method: "POST",
      body: { user_id: user.id, kind: "topup", amount_npr: amount, status: "pending", reference, note: JSON.stringify({ payment_method: method, proof_url: proofUrl }) }
    });
    const token = process.env.BOT_TOKEN;
    const adminChatId = process.env.ADMIN_CHAT_ID;
    if (token && adminChatId) {
      const message = "<b>BRIZZ STORE WALLET TOP-UP</b>\nRef: " + reference +
        "\nAmount: NPR " + amount.toLocaleString("en-IN") +
        "\nCustomer: " + String(user.email || user.id) +
        "\nMethod: " + method + "\n<a href=\"" + proofUrl.replace(/&/g, "&amp;").replace(/"/g, "&quot;") + "\">View payment proof</a>\n\nApprove only after checking payment.";
      await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: adminChatId, text: message, parse_mode: "HTML", disable_web_page_preview: true })
      });
    }
    return send(res, 201, { ok: true, reference, status: "pending", transactionId: rows[0] && rows[0].id });
  } catch (_) {
    return send(res, 502, { error: "Could not submit your top-up request. Please try again." });
  }
};
