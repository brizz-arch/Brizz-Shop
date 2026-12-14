const crypto = require("crypto");
const { send, configReady, currentUser, db, signedProofUrl } = require("../_wallet");
const { getIdempotencyKey } = require("../_checkout-idempotency");

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });
  if (!configReady()) return send(res, 503, { error: "Wallet setup is not complete yet." });

  try {
    const user = await currentUser(req);
    if (!user) return send(res, 401, { error: "Please sign in before requesting a top-up." });
    const idempotencyKey = getIdempotencyKey(req);
    if (!idempotencyKey) return send(res, 400, { error: "Top-up form expired. Please submit the request again." });

    async function existingTopup() {
      const matches = await db(
        "wallet_transactions?idempotency_key=eq." + encodeURIComponent(idempotencyKey) +
        "&select=id,user_id,reference,status,amount_npr,note"
      );
      if (!matches.length) return null;
      const existing = matches[0];
      const details = (() => { try { return JSON.parse(existing.note || "{}"); } catch (_) { return {}; } })();
      if (String(existing.user_id) !== String(user.id) ||
          Number(existing.amount_npr) !== Number(req.body && req.body.amount) ||
          String(details.payment_method || "") !== String(req.body && req.body.payment_method || "") ||
          String(details.proof_path || "") !== String(req.body && req.body.proof_path || "")) {
        const error = new Error("This top-up request key was already used for different details.");
        error.status = 409;
        throw error;
      }
      return existing;
    }

    const prior = await existingTopup();
    if (prior) {
      return send(res, 200, {
        ok: true,
        reference: prior.reference,
        status: prior.status,
        transactionId: prior.id,
        idempotentReplay: true
      });
    }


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
    let rows;
    try {
      rows = await db("wallet_transactions", {
        method: "POST",
        body: {
          user_id: user.id,
          idempotency_key: idempotencyKey,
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
    } catch (insertError) {
      try {
        const recovered = await existingTopup();
        if (recovered) {
          return send(res, 200, {
            ok: true,
            reference: recovered.reference,
            status: recovered.status,
            transactionId: recovered.id,
            idempotentReplay: true
          });
        }
      } catch (lookupError) {
        if (lookupError.status === 409) return send(res, 409, { error: lookupError.message });
      }
      throw insertError;
    }

    const token = process.env.BOT_TOKEN;
    const adminChatId = process.env.ADMIN_CHAT_ID;
    let notificationSent = false;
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
        const notification = await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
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
        const notificationData = await notification.json().catch(() => ({}));
        notificationSent = Boolean(notification.ok && notificationData.ok);
      } catch (_) {
        // The pending request is saved even if the alert cannot be delivered.
      }
    }

    return send(res, 201, {
      ok: true,
      reference,
      status: "pending",
      transactionId: rows[0] && rows[0].id,
      notificationSent: notificationSent
    });
  } catch (error) {
    if (error && error.status === 409) return send(res, 409, { error: error.message });
    console.error("BRIZZ top-up submission failed:", error && error.message);
    return send(res, 502, { error: "Could not submit your top-up request. Retry the same form; it will not create another credit request." });
  }
};
