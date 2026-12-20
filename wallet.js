(function () {
  "use strict";
  const currentPath = location.pathname.endsWith("/") ? location.pathname.slice(0, -1) : location.pathname;
  const authCallback = location.hash.includes("access_token=") ||
    location.hash.includes("error_description=") ||
    new URLSearchParams(location.search).has("code") ||
    new URLSearchParams(location.search).has("token_hash");
  if (currentPath === "/wallet" && !authCallback) {
    const params = new URLSearchParams(location.search);
    if (!params.has("view")) params.set("view", "wallet");
    location.replace("/dashboard?" + params.toString());
    return;
  }
  const $ = (id) => document.getElementById(id);
  const money = (n) => "NPR " + Number(n || 0).toLocaleString("en-IN");
  let supabase = null;
  let config = null;
  let user = null;
  let authEventVersion = 0;
  let isSignup = false;
  let authBoot = null;
  let resendTimer = null;
  const presets = [500, 1000, 1500, 2000];

  const REFERRAL_INTENT_KEY = "brizz_pending_referral_intent";
  const REFERRAL_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
  function pendingReferralIntent() {
    try { return localStorage.getItem(REFERRAL_INTENT_KEY) || ""; } catch (_) { return ""; }
  }
  function decodeReferralIntent(intent) {
    try {
      const part = String(intent || "").split(".")[0];
      if (!part) return null;
      const base64 = part.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - part.length % 4) % 4);
      return JSON.parse(atob(base64));
    } catch (_) { return null; }
  }
  function referralIntentMatchesUser(intent, user) {
    const payload = decodeReferralIntent(intent);
    const createdAt = Date.parse(user && user.created_at || "");
    return Boolean(payload && payload.v === 1 &&
      /^BRZ[A-F0-9]{8}$/.test(String(payload.code || "")) &&
      Number.isFinite(payload.issuedAt) && Number.isFinite(createdAt) &&
      createdAt >= payload.issuedAt - 60000 &&
      createdAt <= payload.issuedAt + REFERRAL_WINDOW_MS);
  }
  async function createReferralIntent(code) {
    const response = await fetch("/api/wallet/referral", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "create-intent", code: String(code || "").trim().toUpperCase() })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.intent) throw new Error(data.error || "That referral link is unavailable.");
    localStorage.setItem(REFERRAL_INTENT_KEY, data.intent);
    return data.intent;
  }
  async function captureReferralIntentFromUrl() {
    const params = new URLSearchParams(location.search);
    const intent = params.get("referral_intent");
    if (intent) localStorage.setItem(REFERRAL_INTENT_KEY, intent);
    const code = params.get("ref");
    if (code) {
      try { await createReferralIntent(code); }
      catch (error) { console.warn("BRIZZ referral link could not be prepared:", error.message); }
    }
  }
  function referralCallbackUrl() {
    const url = new URL("/dashboard", location.origin);
    const intent = pendingReferralIntent();
    if (intent) url.searchParams.set("referral_intent", intent);
    return url.toString();
  }


  function message(id, text, success) {
    const node = $(id);
    node.textContent = text || "";
    node.classList.toggle("success", Boolean(success));
  }
  async function api(path, options) {
    const session = (await supabase.auth.getSession()).data.session;
    if (!session) throw new Error("Please sign in again.");
    const response = await fetch(path, {
      ...options,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.access_token, ...(options && options.headers || {}) }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Request failed.");
    return data;
  }
  function activateAccountView(viewName) {
    const allowed = ["overview","profile","wallet","orders","support","referrals","leaderboard","reseller"];
    const target = allowed.includes(viewName) ? viewName : "overview";
    document.querySelectorAll("[data-account-view]").forEach((button) => button.classList.toggle("active", button.dataset.accountView === target));
    document.querySelectorAll("[data-view]").forEach((view) => view.classList.toggle("hidden", view.dataset.view !== target));
  }
  function showAccount(account) {
    const nextUser = account || null;
    const sameUser = Boolean(user && nextUser && user.id === nextUser.id);
    user = nextUser;
    $("auth-card").classList.toggle("hidden", Boolean(user));
    $("wallet-dashboard").classList.toggle("hidden", !user);
    const intro = document.querySelector(".wallet-intro");
    if (intro) intro.classList.toggle("hidden", Boolean(user));
    if (!user) return;
    const metadata = user.user_metadata || {};
    const displayName = metadata.full_name || metadata.name || user.email?.split("@")[0] || "BRIZZ MEMBER";
    if ($("signed-in-as")) $("signed-in-as").textContent = user.email || "Signed in";
    if ($("dashboard-user-name")) $("dashboard-user-name").textContent = displayName;
    const avatar = metadata.avatar_url || metadata.picture || metadata.photo_url || "";
    const fallback = "/assets/owner/brizz-owner.webp";
    const image = $("dashboard-avatar-image");
    const initial = $("dashboard-avatar-initial");
    if (image) {
      image.onerror = () => { image.onerror = null; image.src = fallback; image.hidden = false; };
      image.hidden = false;
      image.src = avatar.startsWith("https://") || avatar.startsWith("http://") ? avatar : fallback;
    }
    if (initial) initial.hidden = true;
    // Keep the member's current section during token refreshes. Supabase emits
    // auth-state events for refreshes too; resetting to the URL's original view
    // here caused every section to jump back to Overview.
    if (!sameUser) {
      const initialView = new URLSearchParams(location.search).get("view") || "overview";
      activateAccountView(initialView);
      loadWallet();
      loadOrders();
      if (initialView === "support") loadSupport();
      loadAccount();
      attachPendingReferral();
    }
  }
  function paymentInstructions(method) {
    const box = $("payment-instructions");
    const grid = $("payment-qr-grid");
    const hasMethod = method === "eSewa" || method === "QR / Bank transfer";
    if (grid) grid.hidden = !hasMethod;
    document.querySelectorAll("[data-payment-qr]").forEach((card) => {
      const selected = hasMethod && card.dataset.paymentQr === method;
      card.hidden = !selected;
      card.classList.toggle("is-selected", selected);
    });
    if (!box) return;
    if (!hasMethod) {
      box.textContent = "Choose a payment method to display its QR code.";
      return;
    }
    box.textContent = "Scan the " + (method === "eSewa" ? "eSewa" : "Prime Bank") + " QR above, complete the payment, then upload your receipt. Wallet credit is added after manual verification.";
  }
  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (c) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
  }
  function escapeAttr(value) {
    return escapeHtml(value).replace(/\s/g, "%20");
  }
  async function loadWallet() {
    try {
      const data = await api("/api/wallet/balance");
      $("wallet-balance").textContent = money(data.balance);
      renderTransactions(data.transactions || []);
    } catch (error) {
      $("wallet-balance").textContent = "Unavailable";
      $("transactions").textContent = error.message;
    }
  }
  function renderTransactions(rows) {
    const container = $("transactions");
    const added = rows.filter((x) => x.kind === "topup" && x.status === "approved").reduce((s,x) => s + Number(x.amount_npr),0);
    const spent = rows.filter((x) => x.kind === "purchase" && x.status === "approved").reduce((s,x) => s + Number(x.amount_npr),0);
    if ($("total-added")) $("total-added").textContent = money(added);
    if ($("total-spent")) $("total-spent").textContent = money(spent);
    if (!rows.length) {
      container.innerHTML = "<p class='muted'>No wallet activity yet.</p>";
      return;
    }
    container.innerHTML = rows.map((item) => {
      const kind = item.kind === "topup" ? "Wallet top-up" : item.kind === "purchase" ? "Purchase" : item.kind === "refund" ? "Refund" : item.kind;
      return '<div class="transaction"><div><strong>' + escapeHtml(kind) + '</strong><small>' +
        escapeHtml(item.reference || item.id.slice(0, 8)) + " · " +
        new Date(item.created_at).toLocaleString() + '</small></div><div class="transaction-side"><b>' +
        (item.kind === "purchase" ? "−" : "+") + money(item.amount_npr) +
        '</b><span class="status ' + escapeAttr(item.status) + '">' + escapeHtml(item.status) + "</span></div></div>";
    }).join("");
  }

  function orderProgressMarkup(order) {
    const status = String(order.status || "pending").toLowerCase();
    if (status === "cancelled") {
      return '<div class="order-progress-cancelled"><strong>Order cancelled</strong><span>This order is no longer being processed.</span></div>';
    }
    const steps = ["Order received", "Payment verified", "Preparing order", "Delivered"];
    const activeIndex = ({ pending: 0, payment_confirmed: 1, processing: 2, delivered: 3 })[status];
    if (activeIndex === undefined) {
      return '<p class="order-progress-note">Current status: ' + escapeHtml(status.replace(/_/g, " ")) + '</p>';
    }
    const items = steps.map((label, index) => {
      const state = index < activeIndex ? "completed" : index === activeIndex ? "current" : "upcoming";
      return '<li class="order-progress-step ' + state + '"' +
        (index === activeIndex ? ' aria-current="step"' : '') +
        '><span class="order-progress-dot">' + (index < activeIndex ? "✓" : String(index + 1)) +
        '</span><span>' + label + '</span></li>';
    }).join("");
    const notes = {
      pending: "Waiting for the store team to verify your payment.",
      payment_confirmed: "Payment verified. Your order is queued for preparation.",
      processing: "Your order is being prepared. Delivery will appear here when ready.",
      delivered: "Your delivery is ready below."
    };
    const updated = order.delivered_at || order.updated_at || order.created_at;
    return '<div class="order-progress-wrap"><ol class="order-progress">' + items +
      '</ol><p class="order-progress-note">' + notes[status] + '</p>' +
      '<small class="order-last-updated">Last updated: ' +
      escapeHtml(updated ? new Date(updated).toLocaleString() : "Not available") +
      '</small></div>';
  }

  async function loadOrders() {
    const container = $("customer-orders");
    if (!container || !user) return;
    container.innerHTML = "<p class='muted'>Loading your orders...</p>";
    try {
      const data = await api("/api/wallet/orders");
      if (!data.orders || !data.orders.length) {
        container.innerHTML = "<p class='muted'>No orders yet. Your purchases will appear here.</p>";
        return;
      }
      container.innerHTML = data.orders.map((order) => {
        const lines = Array.isArray(order.items) ? order.items.map((item) =>
          escapeHtml(item.product) + " · " + escapeHtml(item.plan) + " × " + Number(item.quantity)
        ).join("<br>") : "Order details unavailable";
        const status = String(order.status || "pending").replace(/_/g, " ");
        return '<article class="customer-order"><div class="customer-order-top"><div><strong>' +
          escapeHtml(order.order_id) + '</strong><small>Placed: ' + new Date(order.created_at).toLocaleString() +
          '</small></div><span class="status ' + escapeAttr(order.status) + '">' + escapeHtml(status) +
          '</span></div>' + orderProgressMarkup(order) +
          '<div class="customer-order-items">' + lines +
          '</div><div class="customer-order-total"><span>Order total</span><strong>' +
          money(order.total_npr) + '</strong></div>' + (order.delivered_content ? '<div class="customer-delivery"><div class="customer-delivery-heading"><strong>Your delivery</strong><button class="ghost-button small" type="button" data-copy-delivery>Copy details</button></div><pre>' + escapeHtml(order.delivered_content) + '</pre><small>Keep your key private. BRIZZ STORE staff will never ask you to share it publicly.</small></div>' : '') + '</article>';
      }).join("");
    } catch (error) {
      container.innerHTML = "<p class='muted'>" + escapeHtml(error.message) + "</p>";
    }
  }

  async function loadTelegramLink() {
    const status = $("telegram-link-status");
    const button = $("generate-telegram-link");
    if (!status || !button) return;
    try {
      const data = await api("/api/wallet/telegram-link");
      if (data.linked) {
        status.textContent = "Connected" + (data.telegramUsername ? " to @" + data.telegramUsername : "") + ". Your bot can use your wallet and website order history.";
        button.disabled = true;
        button.textContent = "Telegram account connected";
      } else {
        status.textContent = "Not connected yet. Generate a one-time code, then send /link to the BRIZZ STORE bot and paste it there.";
        button.disabled = false;
        button.textContent = "Generate one-time code →";
      }
    } catch (error) {
      status.textContent = error.message || "Could not check Telegram connection.";
    }
  }

  async function loadAccount() {
    try {
      const data = await api("/api/wallet/account");
      await loadTelegramLink();
      const p = data.profile || {};
      $("profile-name").value = p.display_name || "";
      $("profile-email").textContent = user && user.email || "";
      $("referral-code").textContent = p.referral_code || "Not available";
      const link = location.origin + "/wallet?ref=" + encodeURIComponent(p.referral_code || "");
      $("referral-link").value = link;
      $("referral-count").textContent = Number(data.referralCount || 0) + " people referred";
      const referralHistory = $("referral-history");
      if (referralHistory) {
        const referredUsers = Array.isArray(data.referredUsers) ? data.referredUsers : [];
        referralHistory.innerHTML = referredUsers.length ? referredUsers.map((member) => {
          const joined = member.joined_at ? new Date(member.joined_at) : null;
          const joinedLabel = joined && !Number.isNaN(joined.getTime())
            ? joined.toLocaleDateString(undefined,{day:"numeric",month:"short",year:"numeric"})
            : "Date unavailable";
          const displayName = escapeHtml(member.display_name || "BRIZZ Member");
          const initial = escapeHtml((member.display_name || "B").trim().charAt(0).toUpperCase() || "B");
          return '<div class="referral-history-row"><span class="referral-history-avatar">' + initial +
            '</span><span class="referral-history-person"><strong>' + displayName +
            '</strong><small>Joined ' + joinedLabel + '</small></span><span class="referral-history-status">JOINED</span></div>';
        }).join("") : '<p class="muted referral-history-empty">No one has joined using your link yet. Share it to invite your first friend.</p>';
      }
      const isApprovedReseller = p.reseller_status === "approved";
      const roleTitle = $("dashboard-account-role");
      if (roleTitle) roleTitle.textContent = isApprovedReseller ? "RESELLER ACCOUNT" : "MEMBER ACCOUNT";
      const roleEyebrow = document.querySelector(".dashboard-user-copy small");
      if (roleEyebrow) {
        roleEyebrow.textContent = isApprovedReseller ? "BRIZZ RESELLER" : "MEMBER ACCOUNT";
        roleEyebrow.classList.toggle("is-reseller", isApprovedReseller);
      }
      $("reseller-status").textContent = "Reseller status: " + String(p.reseller_status || "customer").toUpperCase();
      $("apply-reseller").disabled = ["pending","approved"].includes(p.reseller_status);
      const rows = data.leaderboard || [];
      $("leaderboard-list").innerHTML = rows.length ? rows.map((row,i) =>
        '<div class="leaderboard-row"><span class="leaderboard-rank">#' + (i+1) +
        '</span><div><strong>' + escapeHtml(row.display_name) + '</strong><small>' +
        Number(row.purchases) + ' purchases · ' + Number(row.referrals) + ' referrals</small></div><b>' +
        money(row.spent_npr) + '</b></div>').join("") : "<p class='muted'>No rankings yet.</p>";
    } catch(error) {
      $("leaderboard-list").textContent = error.message;
      $("reseller-status").textContent = error.message;
    }
  }
  async function attachPendingReferral() {
    const intent = pendingReferralIntent();
    if (!intent || !user || !referralIntentMatchesUser(intent, user)) return;
    try {
      await api("/api/wallet/referral", { method:"POST", body:JSON.stringify({ intent }) });
      localStorage.removeItem(REFERRAL_INTENT_KEY);
      message("referral-message", "Referral recorded for your new account.", true);
      loadAccount();
    } catch(error) {
      if (/already attached|own referral|invalid referral intent|referral link is invalid|only counted for accounts created|referral code not found/i.test(error.message)) {
        localStorage.removeItem(REFERRAL_INTENT_KEY);
      }
      message("referral-message", error.message);
    }
  }
  function playClick() {
    if (localStorage.getItem("brizz_sounds") === "off") return;
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) return;
      const ctx = new AudioContext(), osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = "sine"; osc.frequency.setValueAtTime(620,ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(420,ctx.currentTime+0.045);
      gain.gain.setValueAtTime(0.045,ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001,ctx.currentTime+0.055);
      osc.connect(gain); gain.connect(ctx.destination); osc.start(); osc.stop(ctx.currentTime+0.06);
      osc.onended=()=>ctx.close();
    } catch(_) {}
  }
  function setResendVisible(visible) {
    const button = $("resend-verification");
    if (button) button.hidden = !visible;
  }
  function startResendCooldown(seconds) {
    const button = $("resend-verification");
    if (!button) return;
    clearInterval(resendTimer);
    let remaining = seconds;
    button.disabled = true;
    button.textContent = "Resend available in " + remaining + "s";
    resendTimer = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        clearInterval(resendTimer);
        button.disabled = false;
        button.textContent = "Resend verification email";
      } else button.textContent = "Resend available in " + remaining + "s";
    }, 1000);
  }
  function authErrorText(error) {
    return authBoot && authBoot.friendlyAuthError ? authBoot.friendlyAuthError(error) : (error.message || "Could not authenticate.");
  }
  async function resendVerification() {
    const email = $("auth-email").value.trim() || sessionStorage.getItem("brizz_pending_verification_email") || "";
    if (!email) return message("auth-message", "Enter the email address you used to register first.");
    const button = $("resend-verification");
    button.disabled = true;
    try {
      const captchaToken = authBoot && authBoot.getCaptchaToken ? authBoot.getCaptchaToken("wallet-captcha") : null;
      const result = await supabase.auth.resend({
        type: "signup",
        email,
        options: {
          emailRedirectTo: referralCallbackUrl(),
          ...(captchaToken ? { captchaToken } : {})
        }
      });
      if (result.error) throw result.error;
      if (authBoot && authBoot.resetCaptcha) authBoot.resetCaptcha("wallet-captcha");
      sessionStorage.setItem("brizz_pending_verification_email", email);
      message("auth-message", "If this address has a pending account, a fresh confirmation email has been requested. Check your inbox and spam folder.", true);
      startResendCooldown(60);
    } catch (error) {
      if (authBoot && authBoot.resetCaptcha) authBoot.resetCaptcha("wallet-captcha");
      message("auth-message", authErrorText(error));
      if (/rate limit|too many requests/i.test(error.message || "")) startResendCooldown(60);
      else button.disabled = false;
    }
  }

  async function submitAuth(event) {
    event.preventDefault();
    if (!supabase || !supabase.auth) {
      message("auth-message", "Account service is not connected yet. Please refresh in a moment or contact BRIZZ STORE support.");
      return;
    }
    const email = $("auth-email").value.trim();
    const password = $("auth-password").value;
    const button = $("auth-submit");
    button.disabled = true;
    message("auth-message", "");
    try {
      if (isSignup) {
        const captchaToken = authBoot && authBoot.getCaptchaToken ? authBoot.getCaptchaToken("wallet-captcha") : null;
        const result = await supabase.auth.signUp({
          email, password,
          options: {
            data: { full_name: email.split("@")[0], name: email.split("@")[0] },
            emailRedirectTo: referralCallbackUrl(),
            ...(captchaToken ? { captchaToken } : {})
          }
        });
        if (authBoot && authBoot.resetCaptcha) authBoot.resetCaptcha("wallet-captcha");
        if (result.error) throw result.error;
        if (result.data.session) {
          message("auth-message", "Account created successfully.", true);
          showAccount(result.data.user);
        } else {
          sessionStorage.setItem("brizz_pending_verification_email", email);
          setResendVisible(true);
          message("auth-message", "Almost done — check your inbox and confirm your email. Once verified, sign in here. If the email does not arrive, you can request another below.", true);
        }
      } else {
        const captchaToken = authBoot && authBoot.getCaptchaToken ? authBoot.getCaptchaToken("wallet-captcha") : null;
        const result = await supabase.auth.signInWithPassword({
          email,
          password,
          options: { ...(captchaToken ? { captchaToken } : {}) }
        });
        if (result.error) throw result.error;
        if (authBoot && authBoot.resetCaptcha) authBoot.resetCaptcha("wallet-captcha");
        message("auth-message", "Signed in successfully.", true);
        showAccount(result.data.user);
      }
    } catch (error) {
      if (authBoot && authBoot.resetCaptcha) authBoot.resetCaptcha("wallet-captcha");
      if (isSignup || /email not confirmed|rate limit|already registered/i.test(error.message || "")) setResendVisible(true);
      if (/rate limit|too many requests/i.test(error.message || "")) startResendCooldown(60);
      message("auth-message", authErrorText(error));
    } finally {
      button.disabled = false;
    }
  }
  function createTopupIdempotencyKey() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID().toLowerCase();
    }
    const bytes = new Uint8Array(16);
    if (!window.crypto || typeof window.crypto.getRandomValues !== "function") {
      throw new Error("Secure top-up submission is unavailable. Please refresh and try again.");
    }
    window.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
    return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
  }

  async function getTopupIdempotencyKey(customerId, amount, method, file) {
    if (!window.crypto || !window.crypto.subtle || !file || typeof file.arrayBuffer !== "function") {
      throw new Error("Secure receipt verification is unavailable. Please refresh the page.");
    }
    const buffer = await file.arrayBuffer();
    const digest = await window.crypto.subtle.digest("SHA-256", buffer);
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const fingerprint = [customerId, amount, method, hash].join(":");
    const storageKey = "brizz_pending_topup_intent";
    const previous = JSON.parse(localStorage.getItem(storageKey) || "null");
    if (previous && previous.fingerprint === fingerprint &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(previous.key || "")) {
      return previous.key;
    }
    const key = createTopupIdempotencyKey();
    localStorage.setItem(storageKey, JSON.stringify({ fingerprint: fingerprint, key: key }));
    return key;
  }

  async function submitTopup() {
    if (!user) return;
    const amount = Number($("topup-amount").value);
    const method = $("payment-method").value;
    const file = $("payment-proof").files[0];
    if (!Number.isSafeInteger(amount) || amount < 50 || amount > 50000) return message("topup-message", "Enter an amount from NPR 50 to NPR 50,000.");
    if (!method) return message("topup-message", "Choose your payment method.");
    if (!file || !["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 5 * 1024 * 1024) {
      return message("topup-message", "Upload a JPG, PNG or WEBP receipt image up to 5 MB.");
    }
    let idempotencyKey;
    try {
      idempotencyKey = await getTopupIdempotencyKey(user.id, amount, method, file);
    } catch (error) {
      return message("topup-message", error.message || "Secure top-up submission is unavailable.");
    }
    const button = $("submit-topup");
    button.disabled = true;
    button.textContent = "Uploading receipt...";
    message("topup-message", "");
    try {
      const extension = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
      const path = user.id + "/" + idempotencyKey.replace(/-/g, "") + "." + extension;
      const upload = await supabase.storage.from("wallet-proofs").upload(path, file, { contentType: file.type, upsert: false });
      if (upload.error && !/already exists|duplicate/i.test(String(upload.error.message || ""))) throw upload.error;
      button.textContent = "Submitting request...";
      const result = await api("/api/wallet/topup", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({ amount, payment_method: method, proof_path: path })
      });
      message("topup-message", "Request " + result.reference + " submitted. Your balance will update after manual verification.", true);
      try { localStorage.removeItem("brizz_pending_topup_intent"); } catch (_) {}
      $("payment-proof").value = "";
      $("topup-amount").value = "";
      document.querySelectorAll("[data-amount]").forEach((b) => b.classList.remove("active"));
      await loadWallet();
    } catch (error) {
      message("topup-message", error.message || "Could not submit the top-up request.");
    } finally {
      button.disabled = false;
      button.innerHTML = "Submit top-up request <span>→</span>";
    }
  }

  function supportStatusLabel(status) {
    return String(status || "open").replace(/_/g, " ").replace(/\b\w/g, letter => letter.toUpperCase());
  }
  async function loadSupport() {
    const container = $("support-ticket-list");
    if (!container || !user) return;
    container.innerHTML = "<p class='muted'>Loading your support history...</p>";
    try {
      const data = await api("/api/support");
      const tickets = Array.isArray(data.tickets) ? data.tickets : [];
      if (!tickets.length) {
        container.innerHTML = "<p class='muted'>No support tickets yet. Open a ticket above and our team will reply here.</p>";
        return;
      }
      container.innerHTML = tickets.map(ticket => {
        const messages = (ticket.messages || []).map(item => {
          const sender = item.sender_type === "admin" ? "BRIZZ STORE team" : "You";
          return '<article class="support-message ' + (item.sender_type === "admin" ? "from-admin" : "from-customer") + '">' +
            '<div class="support-message-head"><strong>' + sender + '</strong><small>' +
            escapeHtml(item.created_at ? new Date(item.created_at).toLocaleString() : "Time unavailable") +
            '</small></div><p>' + escapeHtml(item.body).replace(/\n/g, "<br>") + '</p></article>';
        }).join("");
        const closed = ticket.status === "closed";
        return '<article class="support-ticket-card" data-support-reference="' + escapeAttr(ticket.public_reference) + '">' +
          '<div class="support-ticket-head"><div><small>REFERENCE · ' + escapeHtml(ticket.public_reference) +
          '</small><h4>' + escapeHtml(ticket.subject) + '</h4><p class="muted">' + escapeHtml(supportStatusLabel(ticket.category)) +
          (ticket.order_id ? " · Order " + escapeHtml(ticket.order_id) : "") + '</p></div><span class="support-status status-' +
          escapeAttr(ticket.status) + '">' + escapeHtml(supportStatusLabel(ticket.status)) + '</span></div>' +
          '<div class="support-thread">' + messages + '</div>' +
          (closed ? '<p class="muted">This ticket is closed. Open a new ticket if you need more help.</p>' :
          '<form class="support-reply-form" data-support-reply-form><label>Reply to this ticket<textarea data-support-reply-message maxlength="3000" rows="3" required placeholder="Write your reply..."></textarea></label><button class="ghost-button small" type="submit">Send reply</button><span class="muted" data-support-reply-status role="status"></span></form>') +
          '</article>';
      }).join("");
    } catch (error) {
      container.innerHTML = '<p class="muted">' + escapeHtml(error.message || "Could not load support history.") + '</p>';
    }
  }

  async function init() {
    $("year").textContent = new Date().getFullYear();
    await captureReferralIntentFromUrl();
    document.addEventListener("click",(event)=>{if(event.target.closest("button,a")) playClick();});
    try {
      if (!window.brizzAuth || typeof window.brizzAuth.bootstrap !== "function") {
        throw new Error("The BRIZZ account loader did not load. Refresh the page.");
      }
      const accountBoot = await window.brizzAuth.bootstrap();
      authBoot = accountBoot;
      config = accountBoot.config;
      supabase = accountBoot.client;
      $("auth-submit").disabled = false;
      $("google-signin").disabled = accountBoot.googleEnabled === false;
      const setupNotes = [];
      if (accountBoot.googleEnabled === false) setupNotes.push("Google sign-in is not enabled in Supabase Auth yet.");
      if (accountBoot.walletBackendReady === false) setupNotes.push("Wallet, orders and profile services still need the server-side Supabase key in Vercel.");
      if (config.payment && config.payment.topup_enabled === false) {
        $("submit-topup").disabled = true;
        message("topup-message", "Deposits are temporarily paused until the official eSewa and bank QR images are added. Please do not send money using any QR shown elsewhere.");
      }
      if (setupNotes.length) message("auth-message", setupNotes.join(" "));

      const initialAuthEventVersion = authEventVersion;
      supabase.auth.onAuthStateChange((_event, newSession) => {
        authEventVersion += 1;
        const nextUser = newSession && newSession.user;
        Promise.resolve().then(() => showAccount(nextUser));
      });
      const session = await supabase.auth.getSession();
      if (session.error) throw session.error;
      // Do not let a late initial-session response undo a sign-out or newer auth event.
      if (authEventVersion === initialAuthEventVersion) {
        showAccount(session.data.session && session.data.session.user);
      }
    } catch (error) {
      $("auth-submit").disabled = true;
      $("google-signin").disabled = true;
      message("auth-message", "Account setup error: " + error.message);
    }
    $("auth-form").addEventListener("submit", submitAuth);
    $("resend-verification").addEventListener("click", resendVerification);
    const callbackParams = new URLSearchParams(location.search);
    const hashParams = new URLSearchParams(location.hash.replace(/^#/, ""));
    const callbackError = callbackParams.get("error_description") || callbackParams.get("error_code") || callbackParams.get("error") || hashParams.get("error_description") || hashParams.get("error_code") || hashParams.get("error");
    if (callbackError) {
      const decoded = callbackError.replace(/\+/g, " ");
      message("auth-message", authErrorText({ message: decoded }), false);
      if (/expired|otp/i.test(decoded)) setResendVisible(true);
    } else if (sessionStorage.getItem("brizz_pending_verification_email")) {
      setResendVisible(true);
    }
    $("google-signin").addEventListener("click", async () => {
      if (!supabase || !supabase.auth) {
        message("auth-message", "Google sign-in is not ready because the account service is not configured.");
        return;
      }
      try {
        const result = await supabase.auth.signInWithOAuth({ provider:"google", options:{ redirectTo:referralCallbackUrl() } });
        if(result.error) throw result.error;
      } catch(error) { message("auth-message",error.message || "Google sign-in could not start."); }
    });
    function navigateAccountView(target, scroll) {
      activateAccountView(target);
      if (target === "support") loadSupport();
      const params = new URLSearchParams(location.search);
      params.set("view", target);
      history.replaceState(null, "", location.pathname + "?" + params.toString() + location.hash);
      if (scroll) {
        const activeView = document.querySelector('[data-view="' + target + '"]');
        if (activeView) activeView.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }
    document.querySelectorAll("[data-account-view]").forEach(button => button.addEventListener("click", () => {
      navigateAccountView(button.dataset.accountView, false);
    }));
    document.querySelectorAll("[data-jump-view]").forEach(button => button.addEventListener("click", () => {
      navigateAccountView(button.dataset.jumpView, true);
    }));
    const memberProfileCard = document.querySelector(".dashboard-user-card");
    if (memberProfileCard) {
      const openProfile = () => navigateAccountView("profile", false);
      memberProfileCard.addEventListener("click", openProfile);
      memberProfileCard.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          openProfile();
        }
      });
    }
    $("sound-toggle").addEventListener("click",()=>{
      const off=localStorage.getItem("brizz_sounds")==="off";
      localStorage.setItem("brizz_sounds",off?"on":"off");
      $("sound-toggle").textContent="Sound: "+(off?"On":"Off");
    });
    $("sound-toggle").textContent="Sound: "+(localStorage.getItem("brizz_sounds")==="off"?"Off":"On");
    $("save-profile").addEventListener("click",async()=>{
      try { await api("/api/wallet/account",{method:"PATCH",body:JSON.stringify({display_name:$("profile-name").value})}); message("profile-message","Profile saved.",true); loadAccount(); }
      catch(error){message("profile-message",error.message);}
    });
    const telegramLinkButton = $("generate-telegram-link");
    if (telegramLinkButton) telegramLinkButton.addEventListener("click", async () => {
      telegramLinkButton.disabled = true;
      message("telegram-link-message", "Generating your one-time code...");
      try {
        const result = await api("/api/wallet/telegram-link", { method: "POST", body: "{}" });
        $("telegram-link-code").textContent = result.code;
        $("telegram-link-code").hidden = false;
        message("telegram-link-message", "Open the BRIZZ STORE bot, send /link, then paste this code. It expires in 10 minutes.", true);
        await loadTelegramLink();
        telegramLinkButton.disabled = false;
      } catch (error) {
        message("telegram-link-message", error.message);
        telegramLinkButton.disabled = false;
      }
    });
    $("copy-referral").addEventListener("click",async()=>{
      try { await navigator.clipboard.writeText($("referral-link").value); message("referral-message","Referral link copied.",true); }
      catch(_){ $("referral-link").select(); message("referral-message","Select and copy your link."); }
    });
    $("apply-reseller").addEventListener("click",async()=>{
      if(!confirm("Apply for reseller access for NPR 1,000? This fee will be deducted from your wallet.")) return;
      const button=$("apply-reseller"); button.disabled=true;
      try { const result=await api("/api/wallet/reseller",{method:"POST",body:"{}"}); message("reseller-message","Application submitted. Reference: "+(result.result&&result.result.reference||"saved"),true); await loadWallet(); await loadAccount(); }
      catch(error){message("reseller-message",error.message);button.disabled=false;}
    });
    $("toggle-auth").addEventListener("click", () => {
      isSignup = !isSignup;
      $("auth-title").textContent = isSignup ? "Create your account" : "Welcome back";
      $("auth-description").textContent = isSignup ? "Use your email to create a BRIZZ STORE account." : "Sign in to manage your wallet.";
      $("auth-submit").innerHTML = isSignup ? "Create account <span>→</span>" : "Sign in <span>→</span>";
      $("toggle-auth").textContent = isSignup ? "Already registered? Sign in" : "New here? Create an account";
      $("resend-verification").hidden = true;
      $("auth-password").autocomplete = isSignup ? "new-password" : "current-password";
      message("auth-message", "");
    });
    const signOutButtons = [$("sign-out"), $("profile-sign-out")].filter(Boolean);
    signOutButtons.forEach((button) => button.addEventListener("click", async () => {
      if (!supabase || !supabase.auth || button.disabled) return;
      signOutButtons.forEach((item) => { item.disabled = true; item.textContent = "Signing out..."; });
      try {
        const result = await supabase.auth.signOut({ scope: "local" });
        if (result.error) throw result.error;
        authEventVersion += 1;
        showAccount(null);
        message("auth-message", "Signed out successfully.", true);
      } catch (error) {
        message("profile-message", error.message || "Could not sign out. Please try again.");
      } finally {
        signOutButtons.forEach((item) => { item.disabled = false; item.textContent = "Sign out"; });
      }
    }));
    document.querySelectorAll(".payment-qr-card img").forEach((img) => {
      img.addEventListener("error", () => {
        const error = img.parentElement.querySelector(".payment-qr-error");
        if (error) error.hidden = false;
        img.hidden = true;
      }, { once: true });
    });
    $("payment-method").addEventListener("change", (event) => paymentInstructions(event.target.value));
    paymentInstructions($("payment-method").value);
    document.querySelectorAll("[data-amount]").forEach((button) => button.addEventListener("click", () => {
      $("topup-amount").value = button.dataset.amount;
      document.querySelectorAll("[data-amount]").forEach((b) => b.classList.toggle("active", b === button));
    }));
    $("submit-topup").addEventListener("click", submitTopup);
    $("refresh-wallet").addEventListener("click", () => { loadWallet(); loadOrders(); });
    $("support-create-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const button = $("support-create-button");
      button.disabled = true;
      message("support-create-status", "Opening your support ticket...");
      try {
        const result = await api("/api/support", {
          method: "POST",
          body: JSON.stringify({
            category: $("support-category").value,
            subject: $("support-subject").value.trim(),
            order_reference: $("support-order-reference").value.trim(),
            message: $("support-message").value.trim()
          })
        });
        $("support-create-form").reset();
        message("support-create-status", "Ticket opened. Reference: " + (result.reference || "saved") + ". Keep this reference for Telegram replies.", true);
        await loadSupport();
      } catch (error) {
        message("support-create-status", error.message || "Could not open your support ticket.");
      } finally {
        button.disabled = false;
      }
    });
    $("support-refresh").addEventListener("click", loadSupport);
    $("support-ticket-list").addEventListener("submit", async (event) => {
      const form = event.target.closest("[data-support-reply-form]");
      if (!form) return;
      event.preventDefault();
      const card = form.closest("[data-support-reference]");
      const textarea = form.querySelector("[data-support-reply-message]");
      const status = form.querySelector("[data-support-reply-status]");
      const button = form.querySelector("button[type='submit']");
      if (!card || !textarea || !textarea.value.trim()) return;
      button.disabled = true;
      status.textContent = "Sending...";
      try {
        await api("/api/support", {
          method: "POST",
          body: JSON.stringify({ reference: card.dataset.supportReference, message: textarea.value.trim() })
        });
        textarea.value = "";
        status.textContent = "Reply sent.";
        await loadSupport();
      } catch (error) {
        status.textContent = error.message || "Could not send reply.";
      } finally {
        button.disabled = false;
      }
    });

    const refreshOrders = $("refresh-orders");
    if (refreshOrders) refreshOrders.addEventListener("click", loadOrders);
    const customerOrders = $("customer-orders");
    if (customerOrders) customerOrders.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-copy-delivery]");
      if (!button) return;
      const delivery = button.closest(".customer-delivery");
      const content = delivery && delivery.querySelector("pre");
      if (!content) return;
      const original = button.textContent;
      try {
        if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error("Clipboard unavailable");
        await navigator.clipboard.writeText(content.textContent || "");
        button.textContent = "Copied!";
      } catch (_) {
        button.textContent = "Select text to copy";
      }
      button.disabled = true;
      window.setTimeout(() => { button.textContent = original; button.disabled = false; }, 1800);
    });
  }
  document.addEventListener("DOMContentLoaded", init);
})();
