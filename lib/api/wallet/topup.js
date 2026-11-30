const crypto = require("crypto");
const { send, configReady, currentUser, db, signedProofUrl } = require("../_wallet");

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });
  if (!configReady()) return send(res, 503, { error: "Wallet setup is not complete yet." });

  try {
    const user = await currentUser(req);
    if (!user) return send(res, 401, { error: "Please sign in before requesting a top-up." });

    const amount = Number(req.body && req.body.amount);
    const method = String(req.body && req.body.payment_method || "").trim();
    const proofPath = String(req.body && req.body.proof_path || "").trim();

    if (!Number.isSafeInteger(amount) || amount < 50 || amount > 50000) {
      return send(res, 400, { error: "Top-up amount must be between NPR 50 and NPR 50,000." });
    }
    if (!["eSewa", "Khalti", "QR / Bank transfer"].includes(method)) {
      return send(res, 400, { error: "Choose a supported payment method." });
    }
    if (!proofPath.startsWith(user.id + "/") || proofPath.includes("..") ||
        !/^[a-zA-Z0-9/_-]+\.(jpg|jpeg|png|webp)$/i.test(proofPath)) {
      return send(res, 400, { error: "Upload your payment receipt using the wallet form." });
    }

    const signedProof = await signedProofUrl(proofPath);
    if (!signedProof) {
      return send(res, 400, { error: "The receipt upload could not be verified. Please upload it again." });
    }

    const reference = "BRZW-" + crypto.randomBytes(5).toString("hex").toUpperCase();
    const rows = await db("wallet_transactions", {
      method: "POST",
      body: {
        user_id: user.id,
        kind: "topup",
        amount_npr: amount,
        status: "pending",
        reference,
        note: JSON.stringify({
          payment_method: method,
          proof_path: proofPath,
          customer_email: String(user.email || "")
        })
      }
    });

    const token = process.env.BOT_TOKEN;
    const adminChatId = process.env.ADMIN_CHAT_ID;
    if (token && adminChatId) {
      const safeEmail = String(user.email || user.id).replace(/[&<>"']/g, "");
      const storeUrl = String(process.env.STORE_URL || "").replace(/\/$/, "");
      const replyMarkup = {
        inline_keyboard: [[
          { text: "✓ Approve & credit", callback_data: "topup:approve:" + rows[0].id },
          { text: "Reject", callback_data: "topup:reject:" + rows[0].id }
        ]].concat(storeUrl ? [[{
          text: "Open Admin & inspect receipt",
          url: storeUrl + "/admin"
        }]] : [])
      };
      const text = "<b>BRIZZ STORE WALLET TOP-UP</b>\nRef: " + reference +
        "\nAmount: NPR " + amount.toLocaleString("en-IN") +
        "\nCustomer: " + safeEmail +
        "\nMethod: " + method +
        "\n\nOpen the Admin page and inspect the uploaded receipt. Confirm the funds arrived before approving.";
      try {
        await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: adminChatId,
            text,
            parse_mode: "HTML",
            disable_web_page_preview: true,
            reply_markup: replyMarkup
          })
        });
      } catch (_) {
        // The pending request is saved even if the alert cannot be delivered.
      }
    }

    return send(res, 201, {
      ok: true,
      reference,
      status: "pending",
      transactionId: rows[0] && rows[0].id
    });
  } catch (error) {
    console.error("BRIZZ top-up submission failed:", error && error.message);
    return send(res, 502, { error: "Could not submit your top-up request. Please try again." });
  }
};
