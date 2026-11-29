const { send, configReady, currentUser, isAdmin, db } = require("../_wallet");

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
    const existing = await db("store_orders?id=eq." + encodeURIComponent(id) + "&select=id,order_id,payment_preference,status,user_id,total_npr");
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
      return send(res, 200, { ok: true, refunded: true, result });
    }

    const updated = await db("store_orders?id=eq." + encodeURIComponent(id), {
      method: "PATCH",
      body: { status: status, ...(status === "delivered" ? { delivered_content: deliveryContent, delivered_at: new Date().toISOString() } : {}), updated_at: new Date().toISOString() }
    });
    if (!Array.isArray(updated) || !updated.length) return send(res, 404, { error: "Order not found." });
    return send(res, 200, { ok: true, order: updated[0] });
  } catch (error) {
    console.error("BRIZZ admin orders error:", error && error.message);
    return send(res, 500, { error: "Could not load or update orders." });
  }
};
