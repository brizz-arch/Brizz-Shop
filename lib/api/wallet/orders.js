const { send, configReady, currentUser, db } = require("../_wallet");

module.exports = async function handler(req, res) {
  if (req.method !== "GET") return send(res, 405, { error: "Method not allowed." });
  if (!configReady()) return send(res, 503, { error: "Wallet service is not configured." });
  try {
    const user = await currentUser(req);
    if (!user) return send(res, 401, { error: "Please sign in to view your orders." });
    const orders = await db(
      "store_orders?user_id=eq." + encodeURIComponent(user.id) +
      "&select=order_id,items,total_npr,status,payment_preference,delivered_content,delivered_at,created_at,updated_at&order=created_at.desc&limit=50"
    );
    return send(res, 200, { orders: orders || [] });
  } catch (error) {
    console.error("BRIZZ customer order history failed:", error && error.message);
    return send(res, 502, { error: "Could not load your order history." });
  }
};
