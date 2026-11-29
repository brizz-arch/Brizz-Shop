const { send, configReady, currentUser, isAdmin, db } = require("../_wallet");
module.exports = async function handler(req, res) {
  if (req.method !== "GET") return send(res, 405, { error: "Method not allowed." });
  if (!configReady()) return send(res, 503, { error: "Wallet setup is not complete yet." });
  try {
    const admin = await currentUser(req);
    if (!admin || !isAdmin(admin)) return send(res, 403, { error: "Admin access required." });
    const rows = await db("wallet_transactions?kind=eq.topup&status=eq.pending&select=id,user_id,amount_npr,reference,note,created_at&order=created_at.asc");
    return send(res, 200, { requests: rows });
  } catch (_) {
    return send(res, 502, { error: "Could not load pending top-ups." });
  }
};
