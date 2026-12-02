const { send } = require("../_wallet");
module.exports = async function handler(req, res) {
  if (req.method !== "GET") return send(res, 405, { error: "Method not allowed." });
  res.setHeader("Cache-Control", "no-store");
  return send(res, 200, {
    supabaseUrl: process.env.SUPABASE_URL || "",
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || "",
    turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || "",
    payment: {
      esewa_id: process.env.ESEWA_ID || "",
      esewa_name: process.env.ESEWA_NAME || "",
      khalti_id: process.env.KHALTI_ID || "",
      khalti_name: process.env.KHALTI_NAME || "",
      bank_name: process.env.BANK_NAME || "",
      bank_account_name: process.env.BANK_ACCOUNT_NAME || "",
      bank_account_number: process.env.BANK_ACCOUNT_NUMBER || "",
      qr_image_url: process.env.PAYMENT_QR_IMAGE_URL || "",
      instructions: process.env.PAYMENT_INSTRUCTIONS || "Use only the payment details officially published by BRIZZ STORE. Contact support if details are missing."
    }
  });
};
