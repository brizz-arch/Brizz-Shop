(function () {
  "use strict";
  const byId = (id) => document.getElementById(id);
  const money = (value) => "NPR " + Number(value).toLocaleString("en-IN");
  let catalog = null;
  let cart = loadCart();
  let activeFilter = "all";
  const SAVED_PRODUCTS_KEY = "brizz_saved_products_v1";
  let savedProductIds = loadSavedProductIds();
  let showSavedOnly = false;
  let activeSort = "featured";
  let toastTimer = null;
  let walletClient = null;
  let currentAuthSession = null;
  let headerWalletBalance = null;
  let headerWalletRequestId = 0;
  let authEventVersion = 0;
  let resellerDiscountPercent = 0;
  let currentCoupon = null;
  let accountIsSignup = false;
  let authBoot = null;
  let accountResendTimer = null;
  function accountAuthMessage(text, success) {
    const node = byId("account-auth-message");
    node.textContent = text || "";
    node.classList.toggle("success", Boolean(success));
  }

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

  let referralAttachInFlight = null;
  function attachReferralIntent(session) {
    const intent = pendingReferralIntent();
    const user = session && session.user;
    if (!intent || !user || !referralIntentMatchesUser(intent, user)) return Promise.resolve();
    if (referralAttachInFlight && referralAttachInFlight.userId === user.id) return referralAttachInFlight.promise;
    const promise = (async () => {
      try {
        const response = await fetch("/api/wallet/referral", {
          method: "POST",
          headers: { "Content-Type":"application/json", Authorization:"Bearer " + session.access_token },
          body: JSON.stringify({ intent })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "Referral could not be recorded.");
        localStorage.removeItem(REFERRAL_INTENT_KEY);
        showToast("Referral linked to your new account");
      } catch (error) {
        if (/already attached|own referral|invalid referral intent|referral link is invalid|only counted for accounts created|referral code not found/i.test(error.message)) {
          localStorage.removeItem(REFERRAL_INTENT_KEY);
        }
      }
    })();
    referralAttachInFlight = { userId:user.id, promise };
    promise.finally(() => {
      if (referralAttachInFlight && referralAttachInFlight.promise === promise) referralAttachInFlight = null;
    });
    return promise;
  }
  function shownPrice(variant, product) {
    const eligibleForResellerDiscount = product && product.category !== "Game Top-Up";
    return resellerDiscountPercent && eligibleForResellerDiscount ? Math.max(1,Math.round(variant.price*(100-resellerDiscountPercent)/100)) : variant.price;
  }

  function loadCart() {
    try {
      const value = JSON.parse(localStorage.getItem("brizz-store-cart") || "[]");
      return Array.isArray(value) ? value : [];
    } catch (_) { return []; }
  }
  function saveCart() {
    try { localStorage.setItem("brizz-store-cart", JSON.stringify(cart)); } catch (_) {}
    updateCartCount();
  }
  function updateCartCount() {
    byId("cart-count").textContent = cart.reduce((sum, item) => sum + item.quantity, 0);
  }
  function getVariant(productId, variantId) {
    const product = catalog.products.find((entry) => entry.id === productId);
    return product && Array.isArray(product.variants) ? product.variants.find((entry) => entry.id === variantId) : null;
  }
  function cartTotal() {
    return cart.reduce((sum, item) => {
      const variant = getVariant(item.productId, item.variantId);
      const product = catalog.products.find((entry) => entry.id === item.productId);
      return sum + (variant ? shownPrice(variant, product) * item.quantity : 0);
    }, 0);
  }
  function showToast(message) {
    const node = byId("toast");
    node.textContent = message;
    node.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove("show"), 2200);
  }
  function renderPublicReferrals(data) {
    const list = byId("public-referral-list");
    if (!list) return;
    const rows = Array.isArray(data.leaderboard) ? data.leaderboard : [];
    byId("public-referrer-count").textContent = Number(data.totalReferrers || 0).toLocaleString("en-IN");
    byId("public-referral-total").textContent = Number(data.totalReferrals || 0).toLocaleString("en-IN");
    if (!rows.length) {
      list.innerHTML = '<div class="public-referral-empty"><strong>The leaderboard starts here.</strong><span>Share your referral link and be the first member on the board.</span></div>';
      return;
    }
    const escape = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (character) =>
      ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[character])
    );
    list.innerHTML = rows.map((row,index) =>
      '<div class="public-referral-row">' +
        '<span class="public-referral-rank">' + (index+1) + '</span>' +
        '<span class="public-referral-avatar">' + escape((row.display_name || "B").trim().charAt(0).toUpperCase() || "B") + '</span>' +
        '<strong class="public-referral-name">' + escape(row.display_name || "BRIZZ Member") + '</strong>' +
        '<span class="public-referral-count">' + Number(row.referral_count || 0).toLocaleString("en-IN") +
          '<small>' + (Number(row.referral_count) === 1 ? "REFERRAL" : "REFERRALS") + '</small></span>' +
      '</div>'
    ).join("");
  }
  async function loadPublicReferrals() {
    const list = byId("public-referral-list");
    if (!list) return;
    try {
      const response = await fetch("/api/wallet/referral", { cache:"no-cache" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Unable to load referral rankings.");
      renderPublicReferrals(data);
    } catch (_) {
      list.innerHTML = '<p class="public-referral-unavailable">Referral rankings are temporarily unavailable. Please refresh the page.</p>';
    }
  }
  function loadSavedProductIds() {
    try {
      const parsed = JSON.parse(localStorage.getItem(SAVED_PRODUCTS_KEY) || "[]");
      return Array.isArray(parsed) ? Array.from(new Set(parsed.filter((id) => typeof id === "string" && id.length > 0))).slice(0, 250) : [];
    } catch (_) { return []; }
  }
  function saveSavedProductIds() {
    try { localStorage.setItem(SAVED_PRODUCTS_KEY, JSON.stringify(savedProductIds)); }
    catch (_) { showToast("Saved list is unavailable in this browser."); }
  }
  function updateSavedControls() {
    const button = byId("show-saved-products");
    const count = byId("saved-product-count");
    if (count) count.textContent = String(savedProductIds.length);
    if (button) {
      button.classList.toggle("active", showSavedOnly);
      button.setAttribute("aria-pressed", showSavedOnly ? "true" : "false");
    }
  }
  function toggleSavedProduct(productId) {
    const id = String(productId || "");
    if (!catalog || !catalog.products.some((product) => product.id === id)) return;
    if (savedProductIds.includes(id)) {
      savedProductIds = savedProductIds.filter((savedId) => savedId !== id);
      showToast("Removed from saved products");
    } else {
      if (savedProductIds.length >= 250) { showToast("Your saved list is full. Remove an item first."); return; }
      savedProductIds = savedProductIds.concat(id);
      showToast("Product saved for later");
    }
    saveSavedProductIds();
    updateSavedControls();
    renderProducts();
  }
  function pruneSavedProductIds() {
    if (!catalog || !Array.isArray(catalog.products)) return;
    const availableIds = new Set(catalog.products.map((product) => product.id));
    const nextIds = savedProductIds.filter((id) => availableIds.has(id));
    if (nextIds.length !== savedProductIds.length) {
      savedProductIds = nextIds;
      saveSavedProductIds();
    }
  }
  function productStartingPrice(product) {
    if (!Array.isArray(product.variants) || !product.variants.length) return null;
    const prices = product.variants.map((variant) => Number(shownPrice(variant, product))).filter((price) => Number.isFinite(price) && price > 0);
    return prices.length ? Math.min(...prices) : null;
  }
  function sortProducts(products) {
    if (activeSort === "featured") return products;
    return products.sort((a, b) => {
      if (activeSort === "name") return String(a.name).localeCompare(String(b.name));
      const aPrice = productStartingPrice(a), bPrice = productStartingPrice(b);
      if (aPrice === null && bPrice !== null) return 1;
      if (bPrice === null && aPrice !== null) return -1;
      if (aPrice === null && bPrice === null) return String(a.name).localeCompare(String(b.name));
      return activeSort === "price-high" ? bPrice - aPrice : aPrice - bPrice;
    });
  }
  function renderProducts() {
    const query = byId("product-search").value.trim().toLowerCase();
    updateSavedControls();
    const products = sortProducts(catalog.products.filter((product) => {
      const productPlatforms = Array.isArray(product.platform) ? product.platform : [product.platform];
      const matchesFilter = activeFilter === "all" || productPlatforms.includes(activeFilter) || product.category === activeFilter;
      const matchesSaved = !showSavedOnly || savedProductIds.includes(product.id);
      const text = (product.name + " " + product.description + " " + product.category).toLowerCase();
      return matchesFilter && matchesSaved && text.includes(query);
    }));
    const grid = byId("product-grid");
    if (!products.length) {
      grid.innerHTML = showSavedOnly
        ? '<div class="empty-state saved-empty"><strong>No saved products yet.</strong><span>Tap the heart on any product to keep it here for later.</span><button class="saved-empty-action" type="button" data-clear-saved>Browse all products</button></div>'
        : activeFilter === "iOS"
          ? '<div class="empty-state ios-empty"><strong>iOS collection is being prepared.</strong><span>We are adding verified iPhone and iPad options. Product names and prices will appear here once confirmed.</span></div>'
          : '<div class="empty-state">No plans match your search. Try another product name.</div>';
      const browseButton = grid.querySelector("[data-clear-saved]");
      if (browseButton) browseButton.addEventListener("click", () => { showSavedOnly = false; activeFilter = "all"; byId("product-search").value = ""; document.querySelectorAll(".filter-tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.filter === "all")); updateSavedControls(); renderProducts(); });
      return;
    }
    grid.innerHTML = products.map((product) => {
      const hasPricing = Array.isArray(product.variants) && product.variants.length > 0;
      const first = hasPricing ? product.variants[0] : null;
      const options = hasPricing ? product.variants.map((variant) =>
        '<option value="' + variant.id + '">' + variant.label + ' — ' + money(shownPrice(variant, product)) + '</option>'
      ).join("") : "";
      const productPlatforms = Array.isArray(product.platform) ? product.platform : [product.platform];
      const platformLabel = productPlatforms.join(" · ");
      const artwork = product.image ? '<img class="product-art-image" src="' + product.image + '" alt="' + product.name + ' artwork" loading="lazy" decoding="async">' : '';
      const isMaintenance = product.status === "maintenance";
      const quoteOnly = !hasPricing && !isMaintenance;
      const quoteLink = 'https://t.me/BrizzXYeager?text=' + encodeURIComponent('Hi BRIZZ STORE, please share current availability and NPR price for ' + product.name + '.');
      const purchase = isMaintenance
        ? '<div class="maintenance-panel"><strong>UNDER MAINTENANCE</strong><span>Purchases are paused while this product is checked.</span></div><button class="add-button" type="button" disabled>Temporarily unavailable</button>'
        : quoteOnly
          ? '<div class="quote-price"><span>PRICE</span><strong>Confirm in NPR</strong></div><a class="add-button quote-button" href="' + quoteLink + '" target="_blank" rel="noreferrer">Ask for price ↗</a>'
          : '<label class="variant-label" for="variant-' + product.id + '">Choose duration</label>' +
            '<select class="variant-select" id="variant-' + product.id + '" aria-label="Choose ' + product.name + ' duration">' + options + '</select>' +
            '<div class="product-purchase"><div class="product-price" id="price-' + product.id + '">' + money(first.price) + '<small>Selected plan</small></div>' +
            '<button class="add-button" type="button" data-add="' + product.id + '">Add to cart</button></div>';
      return '<article class="product-card reference-product-card ' + (isMaintenance ? 'is-maintenance' : '') + (quoteOnly ? ' is-quote' : '') + '" data-product="' + product.id + '">' +
        '<div class="product-art ' + (productPlatforms.includes("Windows PC") ? "product-art-pc" : productPlatforms.includes("Android") ? "product-art-android" : "product-art-ios") + '">' + artwork + '</div>' +
        '<div class="product-info"><div class="product-card-head"><span class="product-badge">' + (isMaintenance ? 'Maintenance' : platformLabel) + '</span><span class="product-category">' + product.category + '</span><button class="favorite-button" type="button" data-favorite="' + product.id + '" aria-label="Save product for later" aria-pressed="' + (savedProductIds.includes(product.id) ? "true" : "false") + '" title="' + (savedProductIds.includes(product.id) ? "Remove from saved" : "Save for later") + '">' + (savedProductIds.includes(product.id) ? "♥" : "♡") + '</button></div>' +
        '<h3>' + product.name + '</h3><p>' + product.description + '</p>' +
        '<div class="product-rating"><span>★★★★★</span><small>BRIZZ STORE</small></div>' +
        purchase + '</div></article>';
    }).join("");
    products.filter((product) => Array.isArray(product.variants) && product.variants.length && product.status !== "maintenance").forEach((product) => {
      const select = byId("variant-" + product.id);
      if (!select) return;
      select.addEventListener("change", () => {
        const variant = product.variants.find((entry) => entry.id === select.value);
        const discountApplies = resellerDiscountPercent && product.category !== "Game Top-Up";
        byId("price-" + product.id).innerHTML = money(shownPrice(variant, product)) + (discountApplies ? "<small>Reseller price · " + resellerDiscountPercent + "% off</small>" : "<small>Selected plan</small>");
      });
    });
    grid.querySelectorAll("[data-add]").forEach((button) => {
      button.addEventListener("click", () => addToCart(button.dataset.add));
    });
    grid.querySelectorAll("[data-favorite]").forEach((button) => {
      button.addEventListener("click", () => toggleSavedProduct(button.dataset.favorite));
    });
  }
  function addToCart(productId) {
    clearCoupon();
    const select = byId("variant-" + productId);
    const variantId = select.value;
    const existing = cart.find((item) => item.productId === productId && item.variantId === variantId);
    if (existing) existing.quantity = Math.min(existing.quantity + 1, 10);
    else cart.push({ productId: productId, variantId: variantId, quantity: 1 });
    saveCart();
    renderCart();
    showToast("Added to your cart");
  }
  function renderCart() {
    const container = byId("cart-items");
    if (!cart.length) {
      container.innerHTML = '<div class="cart-empty">Your cart is empty.<br>Choose a plan to get started.</div>';
    } else {
      container.innerHTML = cart.map((item, index) => {
        const product = catalog.products.find((entry) => entry.id === item.productId);
        const variant = getVariant(item.productId, item.variantId);
        if (!product || !variant) return "";
        return '<div class="cart-row"><div><strong>' + product.name + '</strong><small>' + variant.label + ' · Qty ' + item.quantity + '</small></div>' +
          '<div class="cart-row-side"><b>' + money(shownPrice(variant, product) * item.quantity) + '</b><button class="remove-item" type="button" data-remove="' + index + '">Remove</button></div></div>';
      }).join("");
      container.querySelectorAll("[data-remove]").forEach((button) => {
        button.addEventListener("click", () => {
          cart.splice(Number(button.dataset.remove), 1);
          clearCoupon();
          saveCart();
          renderCart();
        });
      });
    }
    byId("cart-total").textContent = money(cartTotal());
    byId("checkout-total").textContent = money(currentCoupon ? currentCoupon.total_npr : cartTotal());
    const couponSummary = byId("coupon-summary");
    if (couponSummary) couponSummary.textContent = currentCoupon ? "Coupon " + currentCoupon.code + " · You save " + money(currentCoupon.discount_npr) : "";
    byId("checkout-button").disabled = !cart.length;
    byId("checkout-button").style.opacity = cart.length ? "1" : ".45";
  }
  function clearCoupon() {
    currentCoupon = null;
    const input = byId("coupon-code"), message = byId("coupon-message"), summary = byId("coupon-summary");
    if (input) input.value = "";
    if (message) { message.textContent = ""; message.className = "coupon-message"; }
    if (summary) summary.textContent = "";
    if (byId("checkout-total")) byId("checkout-total").textContent = money(cartTotal());
  }
  async function applyCoupon() {
    const code = byId("coupon-code").value.trim().toUpperCase();
    const message = byId("coupon-message"), button = byId("apply-coupon");
    if (!code) { message.textContent = "Enter a coupon code first."; return; }
    button.disabled = true; message.textContent = "Checking coupon...";
    try {
      const response = await fetch("/api/coupon/validate", {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({code,items:cart.map(item=>({productId:item.productId,variantId:item.variantId,quantity:item.quantity}))})});
      const result = await response.json().catch(()=>({}));
      if (!response.ok) throw new Error(result.error || "Coupon could not be applied.");
      currentCoupon = result;
      byId("checkout-total").textContent = money(result.total_npr);
      byId("coupon-summary").textContent = "Coupon " + result.code + " applied · You save " + money(result.discount_npr);
      message.textContent = "Coupon applied successfully."; message.className = "coupon-message success";
    } catch(error) {
      currentCoupon = null;
      byId("checkout-total").textContent = money(cartTotal());
      byId("coupon-summary").textContent = "";
      message.textContent = error.message; message.className = "coupon-message error";
    } finally { button.disabled = false; }
  }
  function configureOrderDetails() {
    const items = cart.map((item) => catalog.products.find((product) => product.id === item.productId)).filter(Boolean);
    const needsPlayerId = items.some((product) => product.orderDetailsRequired);
    const label = byId("order-note-label");
    const field = byId("order-note");
    if (!label || !field) return;
    label.innerHTML = needsPlayerId
      ? 'Free Fire Player ID <span class="optional-label">REQUIRED</span>'
      : 'Order note <span class="optional-label">OPTIONAL</span>';
    field.required = needsPlayerId;
    field.placeholder = needsPlayerId
      ? "Enter your Free Fire Player ID (required for top-up)"
      : "Anything the team should know?";
  }
  function openDialog(id) {
    const dialog = byId(id);
    if (dialog && !dialog.open) dialog.showModal();
    if (id === "account-dialog" && authBoot && authBoot.mountCaptcha) {
      authBoot.mountCaptcha("account-captcha").catch(() => accountAuthMessage("Security check could not load. Refresh and try again."));
    }
  }
  function closeDialog(id) {
    const dialog = byId(id);
    if (dialog && dialog.open) dialog.close();
  }
  async function submitOrder(event) {
    event.preventDefault();
    if (!cart.length) return;
    const form = event.currentTarget;
    const button = byId("submit-order");
    const message = byId("form-message");
    const data = new FormData(form);
    const payload = {
      name: String(data.get("name") || "").trim(),
      contact: String(data.get("contact") || "").trim(),
      payment: String(data.get("payment") || ""),
      note: String(data.get("note") || "").trim(),
      items: cart.map((item) => ({ productId: item.productId, variantId: item.variantId, quantity: item.quantity })),
      couponCode: currentCoupon ? currentCoupon.code : ""
    };
    button.disabled = true;
    button.textContent = "Sending order...";
    message.className = "form-message";
    message.textContent = "";
    try {
      const walletPayment = payload.payment === "Wallet balance";
      if(resellerDiscountPercent && !walletPayment && cart.some((item) => { const product = catalog.products.find((entry) => entry.id === item.productId); return product && product.category !== "Game Top-Up"; })) throw new Error("Reseller pricing is available with Wallet balance checkout. Choose Wallet balance to use your discount.");
      if (!walletClient) throw new Error("Account service is unavailable. Refresh the page and sign in before ordering.");
      const auth = await walletClient.auth.getSession();
      if (auth.error) throw auth.error;
      const session = auth.data && auth.data.session;
      if (!session) throw new Error("Sign in to your BRIZZ account before placing an order. This ensures your purchase appears in My Orders.");
      currentAuthSession = session;
      const sendCheckout = (highValueConfirmed) => {
        if (walletPayment) {
          return fetch("/api/wallet/checkout", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.access_token },
            body: JSON.stringify({
              name: payload.name,
              contact: payload.contact,
              note: payload.note,
              items: payload.items,
              couponCode: payload.couponCode,
              highValueConfirmed
            })
          });
        }
        return fetch("/api/order", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.access_token },
          body: JSON.stringify({ ...payload, highValueConfirmed })
        });
      };

      let response = await sendCheckout(false);
      let result = await response.json().catch(() => ({}));
      if (response.status === 428 && result.confirmationRequired) {
        const amount = money(result.total_npr);
        const firstConfirmation = window.confirm(
          "HIGH-VALUE ORDER CONFIRMATION\n\nYour order total is " + amount +
          ". Please check your selected product, quantity and payment method.\n\nContinue to the final confirmation?"
        );
        if (!firstConfirmation) throw new Error("Order cancelled. Nothing was submitted or charged.");
        const secondConfirmation = window.confirm(
          "FINAL CONFIRMATION\n\nYou are placing an order for " + amount +
          ". Confirm that the details are correct and you want to continue."
        );
        if (!secondConfirmation) throw new Error("Order cancelled. Nothing was submitted or charged.");
        response = await sendCheckout(true);
        result = await response.json().catch(() => ({}));
      }
      if (!response.ok) throw new Error(result.error || "Order could not be sent. Please contact support.");
      if (walletPayment) setHeaderWalletBalance(result.balance);
      message.className = "form-message success";
      message.textContent = walletPayment
        ? "Payment successful. Order " + result.orderId + " is confirmed. Remaining wallet balance: " + money(result.balance) + (result.notificationSent === false ? ". Admin alert is delayed; your order is saved." : ".")
        : "Order request saved. Reference: " + result.orderId + (result.notificationSent === false ? ". Your request is recorded; support notification is delayed. Contact us on Telegram if needed." : ". The BRIZZ STORE team will contact you.");
      cart = [];
      currentCoupon = null;
      saveCart();
      renderCart();
      form.reset();
      configureOrderDetails();
      button.textContent = "Order sent ✓";
      setTimeout(() => {
        closeDialog("checkout-dialog");
        button.disabled = false;
        button.innerHTML = 'Submit order <span>→</span>';
        message.textContent = "";
      }, 3000);
    } catch (error) {
      message.textContent = error.message || "Something went wrong. Contact support on Telegram.";
      button.disabled = false;
      button.innerHTML = 'Submit order <span>→</span>';
    }
  }

  function setHeaderWalletBalance(value) {
    const amount = Number(value);
    headerWalletBalance = Number.isFinite(amount) && amount >= 0 ? amount : null;
    const display = byId("header-wallet-amount");
    if (display) display.textContent = headerWalletBalance === null
      ? "Unavailable"
      : money(headerWalletBalance);
    const option = document.querySelector('#checkout-form select[name="payment"] option[value="Wallet balance"]');
    if (option) option.textContent = headerWalletBalance === null
      ? "Wallet balance · balance unavailable"
      : "Wallet balance · " + money(headerWalletBalance);
  }

  async function refreshHeaderWalletBalance(session) {
    const chip = byId("header-wallet-balance");
    if (!chip) return;
    const requestId = ++headerWalletRequestId;
    if (!session || !session.access_token) {
      chip.hidden = true;
      setHeaderWalletBalance(null);
      const option = document.querySelector('#checkout-form select[name="payment"] option[value="Wallet balance"]');
      if (option) option.textContent = "Wallet balance · sign in first";
      return;
    }
    chip.hidden = false;
    const display = byId("header-wallet-amount");
    if (display) display.textContent = headerWalletBalance === null ? "Loading..." : money(headerWalletBalance);
    try {
      const response = await fetch("/api/wallet/balance?summary=1", {
        headers: { Authorization: "Bearer " + session.access_token },
        cache: "no-store"
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Wallet balance unavailable.");
      if (requestId !== headerWalletRequestId) return;
      setHeaderWalletBalance(data.balance);
    } catch (_) {
      if (requestId !== headerWalletRequestId) return;
      setHeaderWalletBalance(null);
    }
  }

  function updateHeaderAccount(session) {
    currentAuthSession = session || null;
    const link = byId("account-link");
    const signout = byId("header-signout");
    if (!link || !signout) return;
    const label = byId("account-label");
    const avatar = byId("account-avatar-image");
    const initial = byId("account-avatar-initial");
    const metadata = session && session.user && session.user.user_metadata || {};
    const photo = metadata.avatar_url || metadata.picture || metadata.photo_url || "";
    const fallback = "/assets/owner/brizz-owner.webp";
    if (label) label.textContent = session ? "Your dashboard" : "Sign in";
    link.href = session ? "/dashboard?view=overview" : "#account-dialog";
    if (avatar) {
      avatar.onerror = () => { avatar.onerror = null; avatar.src = fallback; avatar.hidden = false; };
      avatar.hidden = false;
      avatar.src = session && (photo.startsWith("https://") || photo.startsWith("http://")) ? photo : fallback;
    }
    if (initial) initial.hidden = true;
    signout.hidden = !session;
    void refreshHeaderWalletBalance(session);
  }
  async function init() {
    byId("year").textContent = new Date().getFullYear();
    await captureReferralIntentFromUrl();
    loadPublicReferrals();
    updateCartCount();
    const mobileMenu = byId("mobile-menu");
    const mobileMenuToggle = byId("mobile-menu-toggle");
    mobileMenuToggle.addEventListener("click", () => {
      mobileMenu.hidden = !mobileMenu.hidden;
      mobileMenuToggle.setAttribute("aria-expanded", String(!mobileMenu.hidden));
    });
    mobileMenu.querySelectorAll("a").forEach((link) => link.addEventListener("click", () => {
      mobileMenu.hidden = true;
      mobileMenuToggle.setAttribute("aria-expanded", "false");
    }));
    document.addEventListener("click", (event) => {
      if (!mobileMenu.hidden && !mobileMenu.contains(event.target) && !mobileMenuToggle.contains(event.target)) {
        mobileMenu.hidden = true;
        mobileMenuToggle.setAttribute("aria-expanded", "false");
      }
    });
    byId("account-link").addEventListener("click", async (event) => {
      event.preventDefault();
      if (!walletClient || !walletClient.auth) {
        openDialog("account-dialog");
        return;
      }
      try {
        // Verify the persisted session at click time instead of trusting a
        // possibly stale header snapshot while Supabase refreshes its token.
        const result = await walletClient.auth.getSession();
        if (result.error) throw result.error;
        const session = result.data && result.data.session;
        updateHeaderAccount(session);
        if (session) location.assign("/dashboard?view=profile");
        else openDialog("account-dialog");
      } catch (error) {
        showToast(error.message || "Could not check your account. Please refresh.");
      }
    });
    byId("account-auth-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!walletClient || !walletClient.auth) return accountAuthMessage("Account service is unavailable. Refresh the page and try again.");
      const button = byId("account-auth-submit");
      button.disabled = true;
      accountAuthMessage("");
      try {
        const email = byId("account-auth-email").value.trim();
        const password = byId("account-auth-password").value;
        if (accountIsSignup) {
          const captchaToken = authBoot && authBoot.getCaptchaToken ? authBoot.getCaptchaToken("account-captcha") : null;
          const result = await walletClient.auth.signUp({ email, password, options: { data: { full_name: email.split("@")[0], name: email.split("@")[0] }, emailRedirectTo: referralCallbackUrl(), ...(captchaToken ? { captchaToken } : {}) } });
          if (authBoot && authBoot.resetCaptcha) authBoot.resetCaptcha("account-captcha");
          if (result.error) throw result.error;
          if (result.data.session) {
            await attachReferralIntent(result.data.session);
            updateHeaderAccount(result.data.session);
            byId("account-dialog").close();
            location.assign("/dashboard?view=overview");
          } else {
            sessionStorage.setItem("brizz_pending_verification_email", email);
            byId("account-resend-verification").hidden = false;
            accountAuthMessage("Account created. Check your inbox and confirm your email before signing in. You can request another email below if needed.", true);
          }
        } else {
          const captchaToken = authBoot && authBoot.getCaptchaToken ? authBoot.getCaptchaToken("account-captcha") : null;
          const result = await walletClient.auth.signInWithPassword({
            email,
            password,
            options: { ...(captchaToken ? { captchaToken } : {}) }
          });
          if (result.error) throw result.error;
          if (authBoot && authBoot.resetCaptcha) authBoot.resetCaptcha("account-captcha");
          updateHeaderAccount(result.data.session);
          byId("account-dialog").close();
          location.assign("/dashboard?view=overview");
        }
      } catch (error) {
        if (authBoot && authBoot.resetCaptcha) authBoot.resetCaptcha("account-captcha");
        if (accountIsSignup || /email not confirmed|rate limit|already registered/i.test(error.message || "")) byId("account-resend-verification").hidden = false;
        accountAuthMessage(authBoot && authBoot.friendlyAuthError ? authBoot.friendlyAuthError(error) : (error.message || "Could not sign in. Please try again."));
      } finally {
        button.disabled = false;
        button.innerHTML = accountIsSignup ? "Create account <span>→</span>" : "Sign in <span>→</span>";
      }
    });
    byId("account-resend-verification").addEventListener("click", async () => {
      const email = byId("account-auth-email").value.trim() || sessionStorage.getItem("brizz_pending_verification_email") || "";
      if (!email) return accountAuthMessage("Enter the email address you registered with first.");
      const button = byId("account-resend-verification");
      button.disabled = true;
      try {
        const captchaToken = authBoot && authBoot.getCaptchaToken ? authBoot.getCaptchaToken("account-captcha") : null;
        const result = await walletClient.auth.resend({
          type: "signup",
          email,
          options: {
            emailRedirectTo: referralCallbackUrl(),
            ...(captchaToken ? { captchaToken } : {})
          }
        });
        if (result.error) throw result.error;
        if (authBoot && authBoot.resetCaptcha) authBoot.resetCaptcha("account-captcha");
        sessionStorage.setItem("brizz_pending_verification_email", email);
        accountAuthMessage("If this address has a pending account, a fresh confirmation email has been requested. Check your inbox and spam folder.", true);
        let remaining = 60;
        button.textContent = "Resend available in 60s";
        clearInterval(accountResendTimer);
        accountResendTimer = setInterval(() => {
          remaining -= 1;
          if (remaining <= 0) { clearInterval(accountResendTimer); button.disabled = false; button.textContent = "Resend verification email"; }
          else button.textContent = "Resend available in " + remaining + "s";
        }, 1000);
      } catch (error) {
        if (authBoot && authBoot.resetCaptcha) authBoot.resetCaptcha("account-captcha");
        accountAuthMessage(authBoot && authBoot.friendlyAuthError ? authBoot.friendlyAuthError(error) : (error.message || "Could not resend verification email."));
        if (/rate limit|too many requests/i.test(error.message || "")) {
          let remaining = 60;
          button.disabled = true;
          button.textContent = "Resend available in 60s";
          clearInterval(accountResendTimer);
          accountResendTimer = setInterval(() => {
            remaining -= 1;
            if (remaining <= 0) { clearInterval(accountResendTimer); button.disabled = false; button.textContent = "Resend verification email"; }
            else button.textContent = "Resend available in " + remaining + "s";
          }, 1000);
        } else button.disabled = false;
      }
    });
    byId("account-auth-toggle").addEventListener("click", () => {
      accountIsSignup = !accountIsSignup;
      byId("account-auth-title").textContent = accountIsSignup ? "Create your account" : "Sign in to BRIZZ";
      byId("account-auth-description").textContent = accountIsSignup ? "Create your BRIZZ member account and keep your orders together." : "Sign in or create your account without leaving the store.";
      byId("account-auth-submit").innerHTML = accountIsSignup ? "Create account <span>→</span>" : "Sign in <span>→</span>";
      byId("account-auth-toggle").textContent = accountIsSignup ? "Already registered? Sign in" : "New here? Create an account";
      byId("account-auth-password").autocomplete = accountIsSignup ? "new-password" : "current-password";
      byId("account-resend-verification").hidden = true;
      accountAuthMessage("");
    });
    byId("account-google-signin").addEventListener("click", async () => {
      if (!walletClient || !walletClient.auth) return accountAuthMessage("Account service is not connected. Refresh and try again.");
      try {
        const result = await walletClient.auth.signInWithOAuth({ provider: "google", options: { redirectTo: referralCallbackUrl() } });
        if (result.error) throw result.error;
      } catch (error) {
        accountAuthMessage(error.message || "Google sign-in could not start.");
      }
    });
    document.addEventListener("click",(event)=>{
      if(!event.target.closest("button,a")) return;
      if(localStorage.getItem("brizz_sounds")==="off") return;
      try {
        const AC=window.AudioContext||window.webkitAudioContext;if(!AC)return;
        const ctx=new AC(),osc=ctx.createOscillator(),gain=ctx.createGain();
        osc.type="sine";osc.frequency.setValueAtTime(620,ctx.currentTime);osc.frequency.exponentialRampToValueAtTime(420,ctx.currentTime+.045);
        gain.gain.setValueAtTime(.06,ctx.currentTime);gain.gain.exponentialRampToValueAtTime(.001,ctx.currentTime+.065);
        osc.connect(gain);gain.connect(ctx.destination);osc.start();osc.stop(ctx.currentTime+.07);osc.onended=()=>ctx.close();
      } catch(_) {}
    });
    try {
      if (!window.brizzAuth || typeof window.brizzAuth.bootstrap !== "function") {
        throw new Error("The BRIZZ account loader did not load. Refresh the page.");
      }
      const accountBoot = await window.brizzAuth.bootstrap();
      authBoot = accountBoot;
      walletClient = accountBoot.client;
      // The account dialog may have opened before auth/CAPTCHA bootstrap finished.
      // Mount now so the already-open dialog does not remain stuck without a challenge.
      const accountDialog = byId("account-dialog");
      if (accountDialog && accountDialog.open && authBoot.mountCaptcha) {
        authBoot.mountCaptcha("account-captcha").catch(() =>
          accountAuthMessage("Security check could not load. Refresh and try again.")
        );
      }
      const initialAuthEventVersion = authEventVersion;
      walletClient.auth.onAuthStateChange((_event, nextSession) => {
        authEventVersion += 1;
        updateHeaderAccount(nextSession);
        if (nextSession) void attachReferralIntent(nextSession);
        if (!nextSession) resellerDiscountPercent = 0;
      });
      const auth = await walletClient.auth.getSession();
      if (auth.error) throw auth.error;
      const session = auth.data && auth.data.session;
      // An auth event may arrive while getSession() is resolving. Do not let
      // an older initial-session result overwrite a newer sign-in/sign-out.
      if (authEventVersion === initialAuthEventVersion) updateHeaderAccount(session);
      if (session) void attachReferralIntent(session);
      byId("account-auth-submit").disabled = false;
      const googleButton = byId("account-google-signin");
      googleButton.disabled = accountBoot.googleEnabled === false;
      const setupNotes = [];
      if (accountBoot.googleEnabled === false) setupNotes.push("Google sign-in is not enabled in Supabase Auth yet.");
      if (accountBoot.walletBackendReady === false) setupNotes.push("Wallet, orders and profile services still need the server-side Supabase key in Vercel.");
      if (accountBoot.googleEnabled === null) setupNotes.push("Google provider status could not be checked; the button remains available to test.");
      accountAuthMessage(setupNotes.join(" "));

      if(session) {
        const profileResponse=await fetch("/api/wallet/account",{headers:{Authorization:"Bearer "+session.access_token}});
        if(profileResponse.ok) {
          const profileData=await profileResponse.json();
          if(profileData.profile && profileData.profile.reseller_status==="approved") resellerDiscountPercent=Number(profileData.discountPercent||10);
        }
      }
    } catch (error) {
      byId("account-auth-submit").disabled = true;
      byId("account-google-signin").disabled = true;
      accountAuthMessage("Account setup error: " + (error.message || "Please refresh and try again."));
    }
    try {
      const response = await fetch("/catalog.json", { cache: "no-cache" });
      if (!response.ok) throw new Error("Catalog unavailable");
      catalog = await response.json();
      pruneSavedProductIds();
      renderProducts();
      renderCart();
    } catch (_) {
      byId("product-grid").innerHTML = '<div class="empty-state">The store catalogue could not load. Please refresh or contact support.</div>';
    }
    byId("product-search").addEventListener("input", renderProducts);
    byId("product-sort").addEventListener("change", (event) => { activeSort = event.currentTarget.value; renderProducts(); });
    byId("show-saved-products").addEventListener("click", () => { showSavedOnly = !showSavedOnly; updateSavedControls(); renderProducts(); });
    document.querySelectorAll(".filter-tab").forEach((button) => {
      button.addEventListener("click", () => {
        activeFilter = button.dataset.filter;
        document.querySelectorAll(".filter-tab").forEach((tab) => tab.classList.toggle("active", tab === button));
        renderProducts();
      });
    });
    byId("header-signout").addEventListener("click", async () => {
      if (!walletClient || !walletClient.auth) return;
      const button = byId("header-signout");
      if (button.disabled) return;
      button.disabled = true;
      try {
        const result = await walletClient.auth.signOut({ scope: "local" });
        if (result.error) throw result.error;
        currentAuthSession = null;
        updateHeaderAccount(null);
        resellerDiscountPercent = 0;
        showToast("Signed out successfully");
      } catch (error) {
        showToast(error.message || "Could not sign out. Please try again.");
      } finally {
        button.disabled = false;
      }
    });
    byId("open-notifications").addEventListener("click", () => {
      if (!currentAuthSession) {
        openDialog("account-dialog");
        return;
      }
      location.assign("/dashboard?view=orders");
    });
    byId("open-cart").addEventListener("click", () => { renderCart(); openDialog("cart-dialog"); });
    byId("checkout-button").addEventListener("click", () => {
      if (!cart.length) return;
      byId("checkout-total").textContent = money(currentCoupon ? currentCoupon.total_npr : cartTotal());
      configureOrderDetails();
      closeDialog("cart-dialog");
      openDialog("checkout-dialog");
    });
    byId("checkout-form").addEventListener("submit", submitOrder);
    byId("apply-coupon").addEventListener("click", applyCoupon);
    byId("coupon-code").addEventListener("input", () => { if (currentCoupon) { currentCoupon = null; byId("coupon-summary").textContent = ""; byId("checkout-total").textContent = money(cartTotal()); byId("coupon-message").textContent = "Apply the updated code to use it."; byId("coupon-message").className = "coupon-message"; } });
    const paymentSelect = byId("checkout-form").elements.payment;
    paymentSelect.addEventListener("change", () => {
      byId("checkout-footnote").textContent = paymentSelect.value === "Wallet balance"
        ? "Your wallet will be charged immediately after the order is confirmed. Make sure your balance covers the total."
        : "This sends an order request only. The BRIZZ STORE team will confirm payment manually.";
    });
    document.querySelectorAll("[data-close]").forEach((button) => {
      button.addEventListener("click", () => closeDialog(button.dataset.close));
    });
    document.querySelectorAll("dialog").forEach((dialog) => {
      dialog.addEventListener("click", (event) => {
        if (event.target === dialog) dialog.close();
      });
    });
  }
  document.addEventListener("DOMContentLoaded", init);
})();