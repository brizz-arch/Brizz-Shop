const { send, configReady, currentUser, db } = require("../_wallet");
module.exports = async function handler(req, res) {
  if (req.method !== "GET") return send(res, 405, { error: "Method not allowed." });
  if (!configReady()) return send(res, 503, { error: "Wallet setup is not complete yet." });
  try {
    const user = await currentUser(req);
    if (!user) return send(res, 401, { error: "Please sign in to view your wallet." });
    const rows = await db("wallets?user_id=eq." + encodeURIComponent(user.id) + "&select=balance_npr");
    const balance = rows[0] ? rows[0].balance_npr : 0;
    if (String(req.query && req.query.summary || "") === "1") {
      return send(res, 200, { balance });
    }
    const transactions = await db("wallet_transactions?user_id=eq." + encodeURIComponent(user.id) + "&select=id,kind,amount_npr,status,reference,created_at&order=created_at.desc&limit=1000");
    return send(res, 200, { balance, transactions });
  } catch (_) {
    return send(res, 502, { error: "Could not load wallet right now." });
  }
};
