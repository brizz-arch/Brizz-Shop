const routes = {
  "/api/order": () => require("../lib/api/order"),
  "/api/support": () => require("../lib/api/support"),
  "/api/admin/support": () => require("../lib/api/admin/support"),
  "/api/maintenance": () => require("../lib/api/maintenance"),
  "/api/set-webhook": () => require("../lib/api/set-webhook"),
  "/api/telegram": () => require("../lib/api/telegram"),
  "/api/admin/orders": () => require("../lib/api/admin/orders"),
  "/api/admin/coupons": () => require("../lib/api/admin/coupons"),
  "/api/coupon/validate": () => require("../lib/api/coupon/validate"),
  "/api/admin/bot-users": () => require("../lib/api/admin/bot-users"),
  "/api/admin/resellers": () => require("../lib/api/admin/resellers"),
  "/api/admin/wallet-approve": () => require("../lib/api/admin/wallet-approve"),
  "/api/admin/wallet-pending": () => require("../lib/api/admin/wallet-pending"),
  "/api/wallet/account": () => require("../lib/api/wallet/account"),
  "/api/wallet/balance": () => require("../lib/api/wallet/balance"),
  "/api/wallet/checkout": () => require("../lib/api/wallet/checkout"),
  // Keep the public auth bootstrap self-contained so it cannot fail because
  // Vercel omitted or failed to bundle a separate helper module.
  "/api/wallet/config": () => async function publicAuthConfig(req, res) {
    if (req.method !== "GET") {
      res.statusCode = 405;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.end(JSON.stringify({ error: "Method not allowed." }));
    }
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
  },
  "/api/wallet/auth-status": () => require("../lib/api/wallet/auth-status"),
  "/api/wallet/orders": () => require("../lib/api/wallet/orders"),
  "/api/wallet/referral": () => require("../lib/api/wallet/referral"),
  "/api/wallet/reseller": () => require("../lib/api/wallet/reseller"),
  "/api/wallet/topup": () => require("../lib/api/wallet/topup"),
  "/api/wallet/telegram-link": () => require("../lib/api/wallet/telegram-link")
};

module.exports = async function handler(req, res) {
  const requested = String((req.query && req.query.path) || "").split("/").filter(Boolean).join("/");
  const pathname = "/api/" + requested;
  const route = routes[pathname];

  if (!route) {
    res.statusCode = 404;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.end(JSON.stringify({ error: "API route not found." }));
  }

  try {
    // Load only the selected route. One broken unrelated module must not crash every API endpoint.
    const handler = route();
    return await handler(req, res);
  } catch (error) {
    console.error("BRIZZ API dispatcher failed:", error && error.stack || error);
    if (res.headersSent) return res.end();
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.end(JSON.stringify({ error: "The server could not complete this request." }));
  }
};
