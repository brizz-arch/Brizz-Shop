const { send, configReady, currentUser, db, isAdmin } = require("../_wallet");
const { configuredOwnerTelegramId } = require("../_telegram-auth");

module.exports = async function handler(req, res) {
  if (!configReady()) return send(res, 503, { error: "Bot user management is not configured." });
  const user = await currentUser(req);
  if (!user || !isAdmin(user)) return send(res, 403, { error: "Admin access required." });

  try {
    if (req.method === "GET") {
      const rows = await db(
        "telegram_bot_users?select=telegram_user_id,username,first_name,last_name,language_code,first_seen_at,last_seen_at,interaction_count,is_banned,ban_reason,banned_at&order=last_seen_at.desc&limit=500"
      );
      const users = rows || [];
      const linkedIds = users.map(row => String(row.telegram_user_id)).filter(id => /^\d+$/.test(id));
      const links = linkedIds.length
        ? await db("telegram_account_links?telegram_user_id=in.(" + linkedIds.map(encodeURIComponent).join(",") + ")&select=telegram_user_id,user_id")
        : [];
      const accountIds = Array.from(new Set((links || []).map(row => row.user_id).filter(Boolean)));
      const profiles = accountIds.length
        ? await db("customer_profiles?user_id=in.(" + accountIds.map(encodeURIComponent).join(",") + ")&select=user_id,display_name,reseller_status")
        : [];
      const linkByTelegram = new Map((links || []).map(row => [String(row.telegram_user_id), row.user_id]));
      const profileByUser = new Map((profiles || []).map(row => [String(row.user_id), row]));
      const enriched = users.map(row => {
        const id = String(row.telegram_user_id);
        const profile = profileByUser.get(String(linkByTelegram.get(id) || ""));
        const isOwner = id === configuredOwnerTelegramId();
        return Object.assign({}, row, {
          role: isOwner ? "owner" : (profile && profile.reseller_status === "approved" ? "reseller" : "user"),
          display_name: profile && profile.display_name ? profile.display_name : null,
          is_banned: isOwner ? false : row.is_banned
        });
      });
      return send(res, 200, { users: enriched });
    }

    if (req.method === "POST") {
      const body = req.body || {};
      const id = String(body.telegram_user_id || "").trim();
      if (!/^\d{1,20}$/.test(id)) return send(res, 400, { error: "Enter a valid Telegram user ID." });
      if (id === configuredOwnerTelegramId()) return send(res, 403, { error: "The BRIZZ STORE owner account is protected and cannot be banned." });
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
