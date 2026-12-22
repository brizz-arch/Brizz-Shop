const crypto = require("crypto");
const { send, configReady, currentUser, db } = require("../_wallet");

module.exports = async function handler(req, res) {
  if (!["GET", "POST", "DELETE"].includes(req.method)) return send(res, 405, { error: "Method not allowed." });
  if (!configReady()) return send(res, 503, { error: "Account linking is not configured." });
  try {
    const user = await currentUser(req);
    if (!user) return send(res, 401, { error: "Please sign in to your BRIZZ STORE account first." });

    if (req.method === "GET") {
      const rows = await db(
        "telegram_account_links?user_id=eq." + encodeURIComponent(user.id) +
        "&select=telegram_username,created_at"
      );
      return send(res, 200, {
        linked: Boolean(rows.length),
        telegramUsername: rows[0] && rows[0].telegram_username || null
      });
    }

    if (req.method === "DELETE") {
      const existing = await db(
        "telegram_account_links?user_id=eq." + encodeURIComponent(user.id) +
        "&select=telegram_user_id"
      );
      if (!existing.length) return send(res, 404, { error: "No Telegram account is currently connected." });

      const telegramUserId = String(existing[0].telegram_user_id);
      const deleted = await db(
        "telegram_account_links?user_id=eq." + encodeURIComponent(user.id) +
        "&telegram_user_id=eq." + encodeURIComponent(telegramUserId) +
        "&select=telegram_user_id",
        { method: "DELETE", prefer: "return=representation" }
      );
      if (!deleted || !deleted.length) return send(res, 409, { error: "The Telegram connection changed. Refresh and try again." });

      // Expire unused codes so an old code cannot silently reconnect the account.
      await db(
        "telegram_link_codes?user_id=eq." + encodeURIComponent(user.id) + "&used_at=is.null",
        { method: "PATCH", body: { expires_at: new Date().toISOString() }, prefer: "return=minimal" }
      );
      return send(res, 200, { ok: true, linked: false });
    }

    const existing = await db(
      "telegram_account_links?user_id=eq." + encodeURIComponent(user.id) + "&select=telegram_user_id"
    );
    if (existing.length) return send(res, 409, { error: "Your BRIZZ account is already connected to Telegram." });

    const code = crypto.randomBytes(4).toString("hex").toUpperCase();
    const codeHash = crypto.createHash("sha256").update(code).digest("hex");
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    await db(
      "telegram_link_codes?user_id=eq." + encodeURIComponent(user.id) + "&used_at=is.null",
      { method: "PATCH", body: { expires_at: new Date().toISOString() }, prefer: "return=minimal" }
    );
    await db("telegram_link_codes", {
      method: "POST",
      body: { code_hash: codeHash, user_id: user.id, expires_at: expiresAt }
    });

    return send(res, 201, { ok: true, code: code, expiresAt: expiresAt, expiresInMinutes: 10 });
  } catch (error) {
    console.error("BRIZZ Telegram link code failed:", error && error.message);
    return send(res, 500, { error: "Could not generate a Telegram link code. Please try again." });
  }
};
