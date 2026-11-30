const { send } = require("../_wallet");

module.exports = async function handler(req, res) {
  if (req.method !== "GET") return send(res, 405, { error: "Method not allowed." });
  res.setHeader("Cache-Control", "no-store");
  const base = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const key = process.env.SUPABASE_ANON_KEY || "";
  if (!base || !key) return send(res, 503, { configured: false, googleEnabled: null, error: "Supabase URL or publishable key is missing." });
  try {
    const response = await fetch(base + "/auth/v1/settings", { headers: { apikey: key } });
    const settings = await response.json().catch(() => ({}));
    if (!response.ok) {
      return send(res, 502, { configured: true, googleEnabled: null, error: settings.msg || settings.message || "Supabase Auth settings could not be read." });
    }
    const external = settings.external || {};
    const googleEnabled = external.google === true ||
      (Array.isArray(external.providers) && external.providers.includes("google"));
    return send(res, 200, {
      configured: true,
      googleEnabled,
      walletBackendReady: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY),
      siteUrl: settings.site_url || null,
      allowedRedirects: settings.uri_allow_list || null
    });
  } catch (error) {
    return send(res, 502, { configured: true, googleEnabled: null, error: error.message || "Supabase Auth settings request failed." });
  }
};
