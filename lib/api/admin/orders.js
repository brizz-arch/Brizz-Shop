const { send, configReady, currentUser, isAdmin, db } = require("../_wallet");

async function notifyTelegramCustomer(order, status, deliveryContent, refunded) {
  const token = process.env.BOT_TOKEN;
  if (!token) return;
  let chatId = order.telegram_user_id || "";
  if (!chatId && order.user_id) {
    try {
      const links = await db(
        "telegram_account_links?user_id=eq." + encodeURIComponent(order.user_id) +
        "&select=telegram_user_id"
      );
      chatId = links[0] && links[0].telegram_user_id || "";
    } catch (_) {}
  }
  if (!chatId) return;

  const title = {
    payment_confirmed: "✅ Payment verified",
    processing: "⚙️ Your order is being processed",
    delivered: "🎉 Your order has been delivered",
    cancelled: "Order cancelled"
  }[status] || "Your order was updated";
  const lines = [
    "BRIZZ STORE",
    title,
    "Order: " + order.order_id,
    "Total: NPR " + Number(order.total_npr || 0).toLocaleString("en-IN")
  ];
  if (status === "cancelled" && refunded) lines.push("Your wallet payment has been refunded to your BRIZZ balance.");
  if (status === "delivered" && deliveryContent) {
    lines.push("", "Your key / access details:", deliveryContent);
    lines.push("", "Keep your key private and do not share it with anyone.");
  } else if (status === "processing") {
    lines.push("The team is preparing your key. You will receive another message when it is ready.");
  } else if (status === "payment_confirmed") {
    lines.push("The store team will now process your order.");
  }
  try {
    await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: lines.join("\n"), disable_web_page_preview: true })
    });
  } catch (_) {
    // The database update is final even if Telegram delivery is temporarily unavailable.
  }
}

module.exports = async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "PATCH") {
    return send(res, 405, { error: "Method not allowed." });
  }
  if (!configReady()) return send(res, 503, { error: "Order database is not configured." });
  try {
    const user = await currentUser(req);
    if (!user) return send(res, 401, { error: "Please sign in again." });
    if (!isAdmin(user)) return send(res, 403, { error: "Admin access required." });

    if (req.method === "GET") {
      const orders = await db("store_orders?select=id,order_id,customer_name,customer_contact,payment_preference,note,items,total_npr,status,delivered_content,created_at,updated_at&order=created_at.desc&limit=100");
      return send(res, 200, { orders: orders || [] });
    }

    let body = req.body;
    if (typeof body === "string") {
      try { body = JSON.parse(body); } catch (_) { return send(res, 400, { error: "Invalid order update." }); }
    }
    const id = String(body && body.order_id || "");
    const status = String(body && body.status || "");
    const allowed = ["payment_confirmed", "processing", "delivered", "cancelled"];
    const deliveryContent = String(body && body.delivery_content || "").trim().slice(0, 5000);
    if (status === "delivered" && !deliveryContent) {
      return send(res, 400, { error: "Add the manually delivered key or fulfilment details before marking this order delivered." });
    }
    if (!/^[0-9a-f-]{36}$/i.test(id) || !allowed.includes(status)) {
      return send(res, 400, { error: "Invalid order or status." });
    }
    const existing = await db("store_orders?id=eq." + encodeURIComponent(id) + "&select=id,order_id,payment_preference,status,user_id,telegram_user_id,total_npr");
    if (!Array.isArray(existing) || !existing.length) return send(res, 404, { error: "Order not found." });
    const order = existing[0];
    const transitions = {
      pending: ["payment_confirmed", "cancelled"],
      payment_confirmed: ["processing", "cancelled"],
      processing: ["delivered", "cancelled"]
    };
    if (!(transitions[order.status] || []).includes(status)) {
      return send(res, 409, { error: "This order can no longer move from " + order.status + " to " + status + "." });
    }

    if (status === "cancelled" && order.payment_preference === "Wallet") {
      const refund = await db("rpc/cancel_wallet_order", {
        method: "POST",
        body: { p_order_uuid: id, p_admin_id: user.id }
      });
      const result = Array.isArray(refund) ? refund[0] : refund;
      if (order.order_id) await db("rpc/release_brizz_coupon",{method:"POST",body:{p_order_id:order.order_id}}).catch((error)=>console.error("BRIZZ coupon release:",error.message));
      await notifyTelegramCustomer(order, status, "", true);
      return send(res, 200, { ok: true, refunded: true, result });
    }

    const updated = await db(
      "store_orders?id=eq." + encodeURIComponent(id) + "&status=eq." + encodeURIComponent(order.status),
      {
      method: "PATCH",
      body: {
        status: status,
        ...(status === "delivered" ? { delivered_content: deliveryContent, delivered_at: new Date().toISOString() } : {}),
        updated_at: new Date().toISOString()
      }
    });
    if (!Array.isArray(updated) || !updated.length) {
      return send(res, 409, { error: "This order was changed by another admin action. Refresh the order list before trying again." });
    }
    if (status === "payment_confirmed" && order.order_id) {
      await db("rpc/confirm_brizz_coupon",{method:"POST",body:{p_order_id:order.order_id}}).catch((error)=>console.error("BRIZZ coupon confirmation:",error.message));
    }
    if (status === "cancelled" && order.order_id) {
      await db("rpc/release_brizz_coupon",{method:"POST",body:{p_order_id:order.order_id}}).catch((error)=>console.error("BRIZZ coupon release:",error.message));
    }
    await notifyTelegramCustomer(order, status, deliveryContent, false);
    return send(res, 200, { ok: true, order: updated[0] });
  } catch (error) {
    console.error("BRIZZ admin orders error:", error && error.message);
    return send(res, 500, { error: "Could not load or update orders." });
  }
};
