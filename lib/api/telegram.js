const catalog = require("../../catalog.json");
const { configReady, db } = require("./_wallet");

async function telegram(method, payload) {
  const token = process.env.BOT_TOKEN;
  if (!token) throw new Error("Telegram bot token is not configured.");
  const response = await fetch("https://api.telegram.org/bot" + token + "/" + method, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) {
    throw new Error(result.description || "Telegram request failed.");
  }
  return result.result;
}

async function sendMessage(chatId, text, extra) {
  return telegram("sendMessage", Object.assign({
    chat_id: chatId,
    text: text,
    disable_web_page_preview: true
  }, extra || {}));
}

async function answerCallback(callbackId, text, showAlert) {
  return telegram("answerCallbackQuery", {
    callback_query_id: callbackId,
    text: text || "Updated",
    show_alert: Boolean(showAlert)
  });
}

function isAdminChat(chatId) {
  return Boolean(process.env.ADMIN_CHAT_ID) &&
    String(chatId) === String(process.env.ADMIN_CHAT_ID);
}

function adminUserId() {
  const value = String(process.env.ADMIN_USER_ID || "").trim();
  if (!value) return null;
  if (!/^[0-9a-f-]{36}$/i.test(value)) {
    throw new Error("ADMIN_USER_ID must be a Supabase user UUID.");
  }
  return value;
}

function orderKeyboard(orderId) {
  return {
    inline_keyboard: [[{
      text: "✓ I verified the payment",
      callback_data: "order:paid:" + orderId
    }]]
  };
}

function topupKeyboard(transactionId) {
  return {
    inline_keyboard: [[
      { text: "✓ Approve & credit", callback_data: "topup:approve:" + transactionId },
      { text: "Reject", callback_data: "topup:reject:" + transactionId }
    ]]
  };
}

async function showPendingOrders(chatId) {
  if (!configReady()) {
    return sendMessage(chatId, "The order database is not configured yet.");
  }
  const rows = await db(
    "store_orders?status=eq.pending&payment_preference=neq.Wallet&select=order_id,customer_name,total_npr&order=created_at.asc&limit=10"
  );
  if (!rows.length) return sendMessage(chatId, "No unpaid orders are waiting for review.");
  await sendMessage(chatId, "BRIZZ STORE — unpaid orders waiting for manual payment checks:");
  for (const order of rows) {
    await sendMessage(
      chatId,
      "Order: " + order.order_id +
      "\nCustomer: " + order.customer_name +
      "\nTotal: NPR " + Number(order.total_npr).toLocaleString("en-IN") +
      "\n\nOnly tap after checking the payment in your receiving account.",
      { reply_markup: orderKeyboard(order.order_id) }
    );
  }
}

async function showPendingTopups(chatId) {
  if (!configReady()) {
    return sendMessage(chatId, "The wallet database is not configured yet.");
  }
  const rows = await db(
    "wallet_transactions?kind=eq.topup&status=eq.pending&select=id,amount_npr,reference&order=created_at.asc&limit=10"
  );
  if (!rows.length) return sendMessage(chatId, "No wallet top-ups are waiting for review.");
  await sendMessage(chatId, "BRIZZ STORE — pending wallet top-ups:");
  for (const item of rows) {
    await sendMessage(
      chatId,
      "Reference: " + item.reference +
      "\nAmount: NPR " + Number(item.amount_npr).toLocaleString("en-IN") +
      "\n\nOpen the private Admin page to inspect the receipt before approving.",
      { reply_markup: topupKeyboard(item.id) }
    );
  }
}

async function handleCallback(callback, chatId) {
  if (!isAdminChat(chatId)) {
    await answerCallback(callback.id, "This action is restricted to the store admin.", true);
    return;
  }

  const parts = String(callback.data || "").split(":");
  const kind = parts[0];
  const action = parts[1];
  const id = parts.slice(2).join(":");

  try {
    if (!configReady()) throw new Error("The BRIZZ database is not configured.");

    if (kind === "order" && action === "paid" && /^BRZ-[A-Z0-9-]{5,40}$/.test(id)) {
      const found = await db(
        "store_orders?order_id=eq." + encodeURIComponent(id) +
        "&select=id,status,payment_preference"
      );
      if (!found.length) throw new Error("Order not found.");
      const order = found[0];
      if (order.payment_preference === "Wallet") {
        throw new Error("Wallet orders are already paid by the wallet checkout.");
      }
      if (order.status !== "pending") {
        throw new Error("This order has already been reviewed. Current status: " + order.status);
      }
      const updated = await db(
        "store_orders?id=eq." + encodeURIComponent(order.id) + "&status=eq.pending",
        {
          method: "PATCH",
          body: { status: "payment_confirmed", updated_at: new Date().toISOString() }
        }
      );
      if (!updated.length) throw new Error("The order changed before this action completed. Refresh /orders.");
      await answerCallback(callback.id, "Payment marked as received.");
      await sendMessage(chatId, "Payment confirmed for " + id + ". You can now move it to Processing in the Admin dashboard.");
      return;
    }

    if (kind === "topup" && ["approve", "reject"].includes(action) &&
        /^[0-9a-f-]{36}$/i.test(id)) {
      if (action === "approve") {
        await db("rpc/approve_wallet_topup", {
          method: "POST",
          body: {
            p_transaction_id: id,
            p_admin_id: adminUserId()
          }
        });
        await answerCallback(callback.id, "Top-up approved. Wallet credited.");
        await sendMessage(chatId, "Top-up approved and wallet credited. Please keep the payment receipt available for your records.");
      } else {
        const reviewedBy = adminUserId();
        const updated = await db(
          "wallet_transactions?id=eq." + encodeURIComponent(id) +
          "&kind=eq.topup&status=eq.pending",
          {
            method: "PATCH",
            body: {
              status: "rejected",
              reviewed_at: new Date().toISOString(),
              ...(reviewedBy ? { reviewed_by: reviewedBy } : {})
            }
          }
        );
        if (!updated.length) throw new Error("This top-up was already reviewed or no longer exists.");
        await answerCallback(callback.id, "Top-up rejected.");
        await sendMessage(chatId, "Top-up rejected. No wallet balance was added.");
      }
      return;
    }

    throw new Error("Unknown or invalid admin action.");
  } catch (error) {
    try {
      await answerCallback(callback.id, "Could not complete: " + (error.message || "request failed"), true);
    } catch (_) {}
    await sendMessage(chatId, "BRIZZ admin action failed: " + (error.message || "Unknown error"));
  }
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).send("Method not allowed");

  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!expectedSecret ||
      req.headers["x-telegram-bot-api-secret-token"] !== expectedSecret) {
    return res.status(401).send("Unauthorized");
  }

  const update = req.body || {};
  const message = update.message;
  const callback = update.callback_query;
  const chatId =
    (message && message.chat && message.chat.id) ||
    (callback && callback.message && callback.message.chat && callback.message.chat.id);

  if (!chatId) return res.status(200).send("OK");

  try {
    if (callback) {
      await handleCallback(callback, chatId);
      return res.status(200).send("OK");
    }

    const rawText = message && message.text || "";
    const command = rawText.trim().split(/\s+/)[0].split("@")[0].toLowerCase();
    const firstName = message && message.from && message.from.first_name || "there";

    if (command === "/start") {
      const welcome = "Welcome to BRIZZ STORE, " + firstName + "! 🇳🇵\n\nBrowse digital access plans, check the price list or contact our support team.\n\nCommands:\n/catalog — View available plans\n/support — Contact support\n/id — Show your Telegram chat ID";
      await sendMessage(chatId, welcome, {
        reply_markup: {
          inline_keyboard: [[
            { text: "Open BRIZZ STORE", url: process.env.STORE_URL || "https://t.me/BrizzXYeager" }
          ], [
            { text: "Contact support", url: "https://t.me/BrizzXYeager" }
          ]]
        }
      });
    } else if (command === "/catalog") {
      const lines = catalog.products.map((product) => {
        const plans = Array.isArray(product.variants) && product.variants.length
          ? product.variants.map((variant) =>
              variant.label + ": NPR " + Number(variant.price).toLocaleString("en-IN")
            ).join(" | ")
          : product.status === "maintenance"
            ? "Temporarily unavailable"
            : "Contact support for current price and availability";
        return product.name + "\n" + plans;
      });
      await sendMessage(
        chatId,
        "BRIZZ STORE — PRICE LIST\n\n" + lines.join("\n\n") +
        "\n\nTo place an order, use the store website or contact support."
      );
    } else if (command === "/support" || command === "/help") {
      await sendMessage(chatId, "Need help with a plan or order?\nContact BRIZZ STORE support: https://t.me/BrizzXYeager");
    } else if (command === "/id") {
      await sendMessage(chatId, "Your Telegram chat ID: " + chatId + "\nUse this as ADMIN_CHAT_ID only if this is the store owner's private chat.");
    } else if (command === "/orders" || command === "/pending") {
      if (!isAdminChat(chatId)) {
        await sendMessage(chatId, "That command is available only to the BRIZZ STORE admin.");
      } else {
        await showPendingOrders(chatId);
      }
    } else if (command === "/topups") {
      if (!isAdminChat(chatId)) {
        await sendMessage(chatId, "That command is available only to the BRIZZ STORE admin.");
      } else {
        await showPendingTopups(chatId);
      }
    } else {
      await sendMessage(chatId, "Welcome to BRIZZ STORE. Use /catalog to view plans or /support to contact our team.");
    }
  } catch (error) {
    console.error("BRIZZ Telegram bot error:", error && error.message);
    try {
      await sendMessage(chatId, "BRIZZ STORE bot is temporarily unable to complete that request. Please try again or contact support.");
    } catch (_) {}
  }

  return res.status(200).send("OK");
};
