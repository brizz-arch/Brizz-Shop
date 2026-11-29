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
      const orders = await db("store_orders?select=id,order_id,customer_name,customer_contact,payment_preference,note,items,total_npr,status,created_at,updated_at&order=created_at.desc&limit=100");
      return send(res, 200, { orders: orders || [] });
    }

    let body = req.body;
    if (typeof body === "string") {
      try { body = JSON.parse(body); } catch (_) { return send(res, 400, { error: "Invalid order update." }); }
    }
    const id = String(body && body.order_id || "");
    const status = String(body && body.status || "");
    const allowed = ["payment_confirmed", "processing", "delivered", "cancelled"];
    if (!/^[0-9a-f-]{36}$/i.test(id) || !allowed.includes(status)) {
      return send(res, 400, { error: "Invalid order or status." });
    }
    const updated = await db("store_orders?id=eq." + encodeURIComponent(id), {
      method: "PATCH",
      body: { status: status, updated_at: new Date().toISOString() }
    });
    if (!Array.isArray(updated) || !updated.length) return send(res, 404, { error: "Order not found." });
    return send(res, 200, { ok: true, order: updated[0] });
  } catch (error) {
    console.error("BRIZZ admin orders error:", error && error.message);
    return send(res, 500, { error: "Could not load or update orders." });
  }
};
