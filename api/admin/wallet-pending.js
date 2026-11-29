const { send, configReady, currentUser, isAdmin, db, signedProofUrl } = require("../_wallet");
module.exports = async function handler(req, res) {
  if (req.method !== "GET") return send(res, 405, { error: "Method not allowed." });
  if (!configReady()) return send(res, 503, { error: "Wallet setup is not complete yet." });
  try {
    const admin = await currentUser(req);
    if (!admin || !isAdmin(admin)) return send(res, 403, { error: "Admin access required." });
    const rows = await db("wallet_transactions?kind=eq.topup&status=eq.pending&select=id,user_id,amount_npr,reference,note,created_at&order=created_at.asc");
    const requests = await Promise.all(rows.map(async (row) => {
      let details = {};
      try { details = JSON.parse(row.note || "{}"); } catch (_) {}
      const proofUrl = details.proof_path ? await signedProofUrl(details.proof_path) : null;
      return {
        id: row.id,
        user_id: row.user_id,
        user_email: details.customer_email || "",
        amount_npr: row.amount_npr,
        reference: row.reference,
        created_at: row.created_at,
        payment_details: { payment_method: details.payment_method || "" },
        proof_url: proofUrl
      };
    }));
    return send(res, 200, { requests });
  } catch (_) {
    return send(res, 502, { error: "Could not load pending top-ups." });
  }
};
