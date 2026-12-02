const { send } = require("../_wallet");
module.exports = async function handler(req, res) {
  if (req.method !== "GET") return send(res, 405, { error: "Method not allowed." });
  res.setHeader("Cache-Control", "no-store");
  return send(res, 200, {
    supabaseUrl: process.env.SUPABASE_URL || "",
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || "",
    turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || "",
    payment: {
      esewa_qr_image_url: "/assets/payments/esewa-qr.svg",
      bank_qr_image_url: "/assets/payments/prime-bank-qr.svg",
      instructions: process.env.PAYMENT_INSTRUCTIONS || "Use only the payment QR displayed by BRIZZ STORE. Contact support if it is missing."
    }
  });
};
