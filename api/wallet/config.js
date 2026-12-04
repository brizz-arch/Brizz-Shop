module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    res.statusCode = 405;
    res.setHeader("Allow", "GET");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.end(JSON.stringify({ error: "Method not allowed." }));
  }

  // Keep this bootstrap route independent from the shared API router.
  // It must always be able to provide public Supabase client configuration.
  res.statusCode = 200;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  return res.end(JSON.stringify({
    supabaseUrl: process.env.SUPABASE_URL || "",
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || "",
    turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || "",
    payment: {
      esewa_qr_image_url: "/assets/payments/esewa-qr.png",
      bank_qr_image_url: "/assets/payments/prime-bank-qr.png",
      topup_enabled: true,
      instructions: "Scan the selected QR, then upload your payment receipt. Your wallet is credited after admin verification."
    }
  }));
};
