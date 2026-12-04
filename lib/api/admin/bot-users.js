const { send, configReady, currentUser, db, isAdmin } = require("../_wallet");

module.exports = async function handler(req, res) {
  if (!configReady()) return send(res, 503, { error: "Bot user management is not configured." });
  const user = await currentUser(req);
  if (!user || !isAdmin(user)) return send(res, 403, { error: "Admin access required." });

  try {
    if (req.method === "GET") {
      const rows = await db(
        "telegram_bot_users?select=telegram_user_id,username,first_name,last_name,language_code,first_seen_at,last_seen_at,interaction_count,is_banned,ban_reason,banned_at&order=last_seen_at.desc&limit=500"
      );
      return send(res, 200, { users: rows || [] });
    }

    if (req.method === "POST") {
      const body = req.body || {};
      const id = String(body.telegram_user_id || "").trim();
      if (!/^\d{1,20}$/.test(id)) return send(res, 400, { error: "Enter a valid Telegram user ID." });
      if (typeof body.is_banned !== "boolean") return send(res, 400, { error: "Choose whether to ban or unban this user." });
      const reason = String(body.ban_reason || "").trim().slice(0, 300);
      const rows = await db(
        "telegram_bot_users?telegram_user_id=eq." + encodeURIComponent(id),
        {
          method: "PATCH",
          body: {
            is_banned: body.is_banned,
            ban_reason: body.is_banned ? (reason || "No reason provided") : null,
            banned_at: body.is_banned ? new Date().toISOString() : null,
            updated_at: new Date().toISOString()
          },
          prefer: "return=representation"
        }
      );
      if (!rows || !rows.length) return send(res, 404, { error: "Telegram user not found. They must message the bot at least once first." });
      return send(res, 200, { user: rows[0] });
    }

    res.setHeader("Allow", "GET, POST");
    return send(res, 405, { error: "Method not allowed." });
  } catch (error) {
    console.error("BRIZZ admin bot users error:", error && error.message);
    return send(res, 500, { error: error.message || "Could not manage bot users." });
  }
};
