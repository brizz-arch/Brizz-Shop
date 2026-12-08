module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    res.statusCode = 405;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.end(JSON.stringify({ error: "Method not allowed." }));
  }

  // Keep this public bootstrap endpoint independent from the wallet database
  // helper: the browser only needs the public Supabase URL and anon key.
  const payload = {
    supabaseUrl: process.env.SUPABASE_URL || "",
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || "",
    turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || "",
    payment: {
      esewa_qr_image_url: "/assets/payments/esewa-qr.png",
      bank_qr_image_url: "/assets/payments/prime-bank-qr.png",
      topup_enabled: true,
      instructions: "Scan the selected QR, then upload your payment receipt. Your wallet is credited after admin verification."
    }
  };

  res.statusCode = 200;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("X-Content-Type-Options", "nosniff");
  return res.end(JSON.stringify(payload));
};
