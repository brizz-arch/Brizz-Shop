const { send, configReady, currentUser, isAdmin, db } = require("./_wallet");

const DEFAULT = {
  enabled: false,
  title: "We are making improvements",
  message: "BRIZZ STORE is undergoing maintenance. We are fixing and improving several parts of the website. Please check back soon."
};

module.exports = async function handler(req, res) {
  if (!["GET", "PATCH"].includes(req.method)) return send(res, 405, { error: "Method not allowed." });
  if (!configReady()) return send(res, 503, { error: "Maintenance settings are not configured." });
  try {
    if (req.method === "GET") {
      const rows = await db("store_settings?key=eq.maintenance_mode&select=value");
      const value = rows && rows[0] && rows[0].value || DEFAULT;
      return send(res, 200, {
        enabled: value.enabled === true,
        title: String(value.title || DEFAULT.title).slice(0, 100),
        message: String(value.message || DEFAULT.message).slice(0, 500)
      });
    }
    const user = await currentUser(req);
    if (!user) return send(res, 401, { error: "Please sign in again." });
    if (!isAdmin(user)) return send(res, 403, { error: "Admin access required." });
    let body = req.body;
    if (typeof body === "string") { try { body = JSON.parse(body); } catch (_) { return send(res, 400, { error: "Invalid setting." }); } }
    if (!body || typeof body.enabled !== "boolean") return send(res, 400, { error: "A valid enabled setting is required." });
    const value = { ...DEFAULT, enabled: body.enabled };
    const rows = await db("store_settings?on_conflict=key", {
      method: "POST", body: { key: "maintenance_mode", value, updated_at: new Date().toISOString() },
      prefer: "resolution=merge-duplicates,return=representation"
    });
    return send(res, 200, { ok: true, enabled: value.enabled, setting: rows && rows[0] });
  } catch (error) {
    console.error("BRIZZ maintenance settings:", error && error.message);
    return send(res, 500, { error: "Could not update maintenance mode." });
  }
};
