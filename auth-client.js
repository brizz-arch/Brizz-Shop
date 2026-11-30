(function () {
  "use strict";

  let bootstrapPromise = null;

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
      return { client, config, googleEnabled, walletBackendReady };
    })().catch((error) => {
      bootstrapPromise = null;
      throw error;
    });
    return bootstrapPromise;
  }

  window.brizzAuth = { bootstrap };
})();
