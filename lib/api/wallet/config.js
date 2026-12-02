const { send } = require("../_wallet");
module.exports = async function handler(req, res) {
  if (req.method !== "GET") return send(res, 405, { error: "Method not allowed." });
  res.setHeader("Cache-Control", "no-store");
  return send(res, 200, {
    supabaseUrl: process.env.SUPABASE_URL || "",
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || "",
    turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || "",
    payment: {
      // Keep deposits disabled until the partner's real QR images are installed.
      // Never display generated/demo QR patterns as payment destinations.
      esewa_qr_image_url: "",
      bank_qr_image_url: "",
      topup_enabled: false,
      instructions: "Wallet deposits are temporarily paused while BRIZZ STORE verifies its official payment QR images. Do not send money to an unverified QR."
    }
  });
};
