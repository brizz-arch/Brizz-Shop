(function () {
  "use strict";
  const byId = (id) => document.getElementById(id);
  const money = (value) => "NPR " + Number(value).toLocaleString("en-IN");
  let catalog = null;
  let cart = loadCart();
  let activeFilter = "all";
  let toastTimer = null;
  let walletClient = null;
  let resellerDiscountPercent = 0;
  function shownPrice(variant) {
    return resellerDiscountPercent ? Math.max(1,Math.round(variant.price*(100-resellerDiscountPercent)/100)) : variant.price;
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
    return product && product.variants.find((entry) => entry.id === variantId);
  }
  function cartTotal() {
    return cart.reduce((sum, item) => {
      const variant = getVariant(item.productId, item.variantId);
      return sum + (variant ? shownPrice(variant) * item.quantity : 0);
    }, 0);
  }
  function showToast(message) {
    const node = byId("toast");
    node.textContent = message;
    node.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove("show"), 2200);
  }
  function renderProducts() {
    const query = byId("product-search").value.trim().toLowerCase();
    const products = catalog.products.filter((product) => {
      const matchesFilter = activeFilter === "all" || product.platform === activeFilter;
      const text = (product.name + " " + product.description + " " + product.category).toLowerCase();
      return matchesFilter && text.includes(query);
    });
    const grid = byId("product-grid");
    if (!products.length) {
      grid.innerHTML = '<div class="empty-state">No plans match your search. Try another product name.</div>';
      return;
    }
    grid.innerHTML = products.map((product) => {
      const first = product.variants[0];
      const options = product.variants.map((variant) =>
        '<option value="' + variant.id + '">' + variant.label + ' — ' + money(shownPrice(variant)) + '</option>'
      ).join("");
      return '<article class="product-card" data-product="' + product.id + '">' +
        '<div class="product-card-head"><span class="product-icon">' + (product.platform === "Android" ? "A" : "PC") + '</span><span class="product-badge">' + product.badge + '</span></div>' +
        '<div class="product-art ' + (product.platform === "Android" ? "product-art-android" : "product-art-pc") + '"><span class="product-art-label">BRIZZ / DIGITAL ACCESS</span><strong>' + product.name + '</strong><small>' + product.category + ' · NEPAL 🇳🇵</small><i>B.</i></div>' +
        '<h3>' + product.name + '</h3><p>' + product.description + '</p>' +
        '<div class="product-meta"><span>PLATFORM</span><strong>' + product.platform + '</strong></div>' +
        '<label class="variant-label" for="variant-' + product.id + '">Choose duration</label>' +
        '<select class="variant-select" id="variant-' + product.id + '" aria-label="Choose ' + product.name + ' duration">' + options + '</select>' +
        '<div class="product-purchase"><div class="product-price" id="price-' + product.id + '">' + money(first.price) + '<small>Selected plan</small></div>' +
        '<button class="add-button" type="button" data-add="' + product.id + '">Add to cart +</button></div></article>';
    }).join("");
    products.forEach((product) => {
      const select = byId("variant-" + product.id);
      select.addEventListener("change", () => {
        const variant = product.variants.find((entry) => entry.id === select.value);
        byId("price-" + product.id).innerHTML = money(shownPrice(variant)) + (resellerDiscountPercent ? "<small>Reseller price · "+resellerDiscountPercent+"% off</small>" : "<small>Selected plan</small>");
      });
    });
    grid.querySelectorAll("[data-add]").forEach((button) => {
      button.addEventListener("click", () => addToCart(button.dataset.add));
    });
  }
  function addToCart(productId) {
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
          '<div class="cart-row-side"><b>' + money(shownPrice(variant) * item.quantity) + '</b><button class="remove-item" type="button" data-remove="' + index + '">Remove</button></div></div>';
      }).join("");
      container.querySelectorAll("[data-remove]").forEach((button) => {
        button.addEventListener("click", () => {
          cart.splice(Number(button.dataset.remove), 1);
          saveCart();
          renderCart();
        });
      });
    }
    byId("cart-total").textContent = money(cartTotal());
    byId("checkout-total").textContent = money(cartTotal());
    byId("checkout-button").disabled = !cart.length;
    byId("checkout-button").style.opacity = cart.length ? "1" : ".45";
  }
  function openDialog(id) {
    const dialog = byId(id);
    if (dialog && !dialog.open) dialog.showModal();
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
      items: cart.map((item) => ({ productId: item.productId, variantId: item.variantId, quantity: item.quantity }))
    };
    button.disabled = true;
    button.textContent = "Sending order...";
    message.className = "form-message";
    message.textContent = "";
    try {
      const walletPayment = payload.payment === "Wallet balance";
      if(resellerDiscountPercent && !walletPayment) throw new Error("Reseller pricing is available with Wallet balance checkout. Choose Wallet balance to use your discount.");
      let response;
      if (walletPayment) {
        if (!walletClient) throw new Error("Wallet service is not configured. Please contact BRIZZ STORE support.");
        const auth = await walletClient.auth.getSession();
        const session = auth.data && auth.data.session;
        if (!session) throw new Error("Please sign in to your wallet first: open the Wallet page, sign in, then return here.");
        response = await fetch("/api/wallet/checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.access_token },
          body: JSON.stringify({ name: payload.name, contact: payload.contact, note: payload.note, items: payload.items })
        });
      } else {
        response = await fetch("/api/order", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
      }
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Order could not be sent. Please contact support.");
      message.className = "form-message success";
      message.textContent = walletPayment
        ? "Payment successful. Order " + result.orderId + " is confirmed. Remaining wallet balance: " + money(result.balance) + (result.notificationSent === false ? ". Admin alert is delayed; your order is saved." : ".")
        : "Order request saved. Reference: " + result.orderId + (result.notificationSent === false ? ". Your request is recorded; support notification is delayed. Contact us on Telegram if needed." : ". The BRIZZ STORE team will contact you.");
      cart = [];
      saveCart();
      renderCart();
      form.reset();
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

  function updateHeaderAccount(session) {
    const link = byId("account-link");
    const signout = byId("header-signout");
    if (!link || !signout) return;
    link.textContent = session ? "My account ↗" : "Sign in ↗";
    link.href = "/wallet";
    signout.hidden = !session;
  }

  async function init() {
    byId("year").textContent = new Date().getFullYear();
    updateCartCount();
    document.addEventListener("click",(event)=>{
      if(!event.target.closest("button,a")) return;
      if(localStorage.getItem("brizz_sounds")==="off") return;
      try {
        const AC=window.AudioContext||window.webkitAudioContext;if(!AC)return;
        const ctx=new AC(),osc=ctx.createOscillator(),gain=ctx.createGain();
        osc.type="sine";osc.frequency.setValueAtTime(620,ctx.currentTime);osc.frequency.exponentialRampToValueAtTime(420,ctx.currentTime+.045);
        gain.gain.setValueAtTime(.04,ctx.currentTime);gain.gain.exponentialRampToValueAtTime(.001,ctx.currentTime+.055);
        osc.connect(gain);gain.connect(ctx.destination);osc.start();osc.stop(ctx.currentTime+.06);osc.onended=()=>ctx.close();
      } catch(_) {}
    });
    try {
      const walletConfigResponse = await fetch("/api/wallet/config", { cache: "no-store" });
      const walletConfig = await walletConfigResponse.json().catch(() => ({}));
      if (walletConfigResponse.ok && walletConfig.supabaseUrl && walletConfig.supabaseAnonKey && window.supabase && window.supabase.createClient) {
        walletClient = window.supabase.createClient(walletConfig.supabaseUrl, walletConfig.supabaseAnonKey);
        const auth = await walletClient.auth.getSession();
        const session = auth.data && auth.data.session;
        updateHeaderAccount(session);
        walletClient.auth.onAuthStateChange((_event, nextSession) => updateHeaderAccount(nextSession));
        if(session) {
          const profileResponse=await fetch("/api/wallet/account",{headers:{Authorization:"Bearer "+session.access_token}});
          if(profileResponse.ok) {
            const profileData=await profileResponse.json();
            if(profileData.profile && profileData.profile.reseller_status==="approved") resellerDiscountPercent=Number(profileData.discountPercent||10);
          }
        }
      }
    } catch (_) {}
    try {
      const response = await fetch("/catalog.json", { cache: "no-cache" });
      if (!response.ok) throw new Error("Catalog unavailable");
      catalog = await response.json();
      renderProducts();
      renderCart();
    } catch (_) {
      byId("product-grid").innerHTML = '<div class="empty-state">The store catalogue could not load. Please refresh or contact support.</div>';
    }
    byId("product-search").addEventListener("input", renderProducts);
    document.querySelectorAll(".filter-tab").forEach((button) => {
      button.addEventListener("click", () => {
        activeFilter = button.dataset.filter;
        document.querySelectorAll(".filter-tab").forEach((tab) => tab.classList.toggle("active", tab === button));
        renderProducts();
      });
    });
    byId("header-signout").addEventListener("click", async () => {
      if (!walletClient) return;
      const result = await walletClient.auth.signOut();
      if (result.error) showToast("Could not sign out. Please try again.");
      else showToast("Signed out successfully");
    });
    byId("open-cart").addEventListener("click", () => { renderCart(); openDialog("cart-dialog"); });
    byId("checkout-button").addEventListener("click", () => {
      if (!cart.length) return;
      byId("checkout-total").textContent = money(cartTotal());
      closeDialog("cart-dialog");
      openDialog("checkout-dialog");
    });
    byId("checkout-form").addEventListener("submit", submitOrder);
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