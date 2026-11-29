const { send, configReady, currentUser, isAdmin, db } = require("../_wallet");
module.exports = async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });
  if (!configReady()) return send(res, 503, { error: "Wallet setup is not complete yet." });
  try {
    const admin = await currentUser(req);
    if (!admin || !isAdmin(admin)) return send(res, 403, { error: "Admin access required." });
    const id = String(req.body && req.body.transaction_id || "");
    const approve = req.body && req.body.approve === true;
    if (!/^[0-9a-f-]{36}$/i.test(id)) return send(res, 400, { error: "Invalid transaction ID." });
    if (approve) {
      const result = await db("rpc/approve_wallet_topup", {
        method: "POST",
        body: { p_transaction_id: id, p_admin_id: admin.id },
        prefer: "return=representation"
      });
      return send(res, 200, { ok: true, result });
    }
    const rows = await db("wallet_transactions?id=eq." + encodeURIComponent(id) + "&kind=eq.topup&status=eq.pending", {
      method: "PATCH",
      body: { status: "rejected", reviewed_at: new Date().toISOString(), reviewed_by: admin.id }
    });
    if (!rows || !rows.length) return send(res, 409, { error: "Top-up is missing or already reviewed." });
    return send(res, 200, { ok: true, status: "rejected" });
  } catch (_) {
    return send(res, 502, { error: "Could not review this top-up." });
  }
};
