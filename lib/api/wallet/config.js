const { send } = require("../_wallet");
module.exports = async function handler(req, res) {
  if (req.method !== "GET") return send(res, 405, { error: "Method not allowed." });
  res.setHeader("Cache-Control", "no-store");
  return send(res, 200, {
    supabaseUrl: process.env.SUPABASE_URL || "",
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || "",
    turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || "",
    payment: {
      // Official partner-provided QR images, cropped to exclude account-holder details.
      esewa_qr_image_url: "/assets/payments/esewa-qr.png",
      bank_qr_image_url: "/assets/payments/prime-bank-qr.png",
      topup_enabled: true,
      instructions: "Scan the selected QR, then upload your payment receipt. Your wallet is credited after admin verification."
    }
  });
};
