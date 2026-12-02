(function () {
  "use strict";

  let bootstrapPromise = null;
  let authConfig = null;
  const captchaWidgets = new Map();
  const captchaTokens = new Map();
  let turnstilePromise = null;

  function loadTurnstile() {
    if (window.turnstile) return Promise.resolve();
    if (turnstilePromise) return turnstilePromise;
    turnstilePromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.defer = true;
      script.onload = () => window.turnstile ? resolve() : reject(new Error("Cloudflare security check did not initialize."));
      script.onerror = () => reject(new Error("Could not load the Cloudflare security check. Check your connection."));
      document.head.appendChild(script);
    }).catch((error) => { turnstilePromise = null; throw error; });
    return turnstilePromise;
  }

  async function mountCaptcha(containerId) {
    if (!authConfig || !authConfig.turnstileSiteKey) return;
    const container = document.getElementById(containerId);
    if (!container || captchaWidgets.has(containerId)) return;
    await loadTurnstile();
    const id = window.turnstile.render(container, {
      sitekey: authConfig.turnstileSiteKey,
      theme: "dark",
      callback: (token) => captchaTokens.set(containerId, token),
      "expired-callback": () => captchaTokens.delete(containerId),
      "error-callback": () => captchaTokens.delete(containerId)
    });
    captchaWidgets.set(containerId, id);
  }

  function takeCaptchaToken(containerId) {
    if (!authConfig || !authConfig.turnstileSiteKey) return null;
    const token = captchaTokens.get(containerId);
    if (!token) throw new Error("Complete the Cloudflare security check before creating your account.");
    captchaTokens.delete(containerId);
    const widget = captchaWidgets.get(containerId);
    if (widget && window.turnstile) window.turnstile.reset(widget);
    return token;
  }

  function resetCaptcha(containerId) {
    captchaTokens.delete(containerId);
    const widget = captchaWidgets.get(containerId);
    if (widget && window.turnstile) window.turnstile.reset(widget);
  }

  function friendlyAuthError(error) {
    const raw = String(error && (error.message || error.code) || "Authentication failed.");
    const lower = raw.toLowerCase();
    if (lower.includes("email rate limit") || lower.includes("over_email_send_rate_limit")) return "Email sending is temporarily rate-limited. Please wait before requesting another verification email. We are setting up higher-capacity email delivery.";
    if (lower.includes("email not confirmed")) return "Your email is not verified yet. Open the confirmation link sent to your inbox, then sign in again.";
    if (lower.includes("otp_expired") || lower.includes("token has expired") || lower.includes("expired")) return "That confirmation link has expired. Request a fresh verification email below.";
    if (lower.includes("captcha") || lower.includes("challenge")) return "The security check could not be verified. Complete it again and retry.";
    return raw;
  }

  function hasClient() {
    return Boolean(window.supabase && typeof window.supabase.createClient === "function");
  }

  function loadScript(url) {
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      const timer = setTimeout(() => {
        script.remove();
        reject(new Error("Timed out loading Supabase from " + new URL(url).hostname));
      }, 12000);
      script.src = url;
      script.async = true;
      script.onload = () => {
        clearTimeout(timer);
        if (hasClient()) resolve();
        else {
          script.remove();
          reject(new Error("Supabase library loaded without createClient"));
        }
      };
      script.onerror = () => {
        clearTimeout(timer);
        script.remove();
        reject(new Error("Could not load Supabase from " + new URL(url).hostname));
      };
      document.head.appendChild(script);
    });
  }

  async function loadSdk() {
    if (hasClient()) return;
    const failures = [];
    try {
      const module = await import("https://esm.sh/@supabase/supabase-js@2?bundle");
      if (module && typeof module.createClient === "function") {
        window.supabase = Object.assign({}, window.supabase || {}, { createClient: module.createClient });
        return;
      }
      failures.push("ES module did not expose createClient");
    } catch (error) {
      failures.push("esm.sh: " + (error && error.message ? error.message : "unavailable"));
    }
    const fallbacks = [
      "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js",
      "https://unpkg.com/@supabase/supabase-js@2/dist/umd/supabase.js"
    ];
    for (const url of fallbacks) {
      try {
        await loadScript(url);
        if (hasClient()) return;
      } catch (error) {
        failures.push(error.message || String(error));
      }
    }
    throw new Error("Supabase's browser library could not load. Check your connection or allow esm.sh, jsDelivr or unpkg. " + failures.join(" | "));
  }

  async function bootstrap() {
    if (bootstrapPromise) return bootstrapPromise;
    bootstrapPromise = (async () => {
      const response = await fetch("/api/wallet/config", { cache: "no-store" });
      const config = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(config.error || "The account configuration endpoint returned HTTP " + response.status + ".");
      if (!config.supabaseUrl || !config.supabaseAnonKey) {
        throw new Error("Supabase URL or publishable key is missing from the production configuration.");
      }
      authConfig = config;
      await loadSdk();
      const client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey, {
        auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: true }
      });
      let googleEnabled = null;
      let walletBackendReady = null;
      try {
        const statusResponse = await fetch("/api/wallet/auth-status", { cache: "no-store" });
        const status = await statusResponse.json().catch(() => ({}));
        if (statusResponse.ok) {
          if (status.googleEnabled !== undefined) googleEnabled = status.googleEnabled;
          if (status.walletBackendReady !== undefined) walletBackendReady = status.walletBackendReady;
        }
      } catch (_) {}
      const captchaMounts = ["wallet-captcha"];
      await Promise.all(captchaMounts.map((id) => mountCaptcha(id).catch((error) => {
        const node = document.getElementById(id);
        if (node) node.textContent = "Security check unavailable. Refresh the page and try again.";
      })));
      return {
        client, config, googleEnabled, walletBackendReady,
        getCaptchaToken: takeCaptchaToken,
        resetCaptcha,
        mountCaptcha,
        friendlyAuthError
      };
    })().catch((error) => {
      bootstrapPromise = null;
      throw error;
    });
    return bootstrapPromise;
  }

  window.brizzAuth = { bootstrap, friendlyAuthError };
})();
