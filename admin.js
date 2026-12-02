(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  let supabase = null;
  let session = null;
  let adminData = { orders: [], topups: [], resellers: [] };
  let activeTab = "orders";
  function showMessage(text, success) {
    $("admin-message").textContent = text || "";
    $("admin-message").classList.toggle("success", Boolean(success));
  }
  async function request(path, body, method) {
    const response = await fetch(path, {
      method: method || (body ? "POST" : "GET"),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.access_token },
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Request failed.");
    return data;
  }
  function safe(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
  }
  function dateLabel(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "Date unavailable" : date.toLocaleString();
  }
  function updateMetrics() {
    const orders = adminData.orders;
    const put = (id, value) => { const node = $(id); if (node) node.textContent = String(value); };
    put("metric-orders", orders.length);
    put("metric-pending", orders.filter(x => x.status === "pending").length);
    put("metric-completed", orders.filter(x => x.status === "delivered").length);
    put("metric-topups", adminData.topups.length);
  }
  function applyAdminSearch() {
    const query = ($("admin-search")?.value || "").trim().toLowerCase();
    const sectionId = activeTab === "orders" ? "orders-section" : activeTab === "wallet" ? "wallet-section" : "resellers-section";
    const cards = Array.from(document.querySelectorAll("#" + sectionId + " .review-card, #" + sectionId + " .order-card"));
    let visible = 0;
    cards.forEach(card => {
      const match = !query || card.textContent.toLowerCase().includes(query);
      card.hidden = !match;
      if (match) visible++;
    });
    const count = $("admin-result-count");
    if (count) count.textContent = query ? visible + " matching record(s)" : cards.length + " record(s)";
  }
  function exportOrders() {
    const rows = [["Order ID","Customer","Contact","Total NPR","Payment","Status","Created"]];
    adminData.orders.forEach(item => rows.push([item.order_id,item.customer_name,item.customer_contact,item.total_npr,item.payment_preference,item.status,item.created_at]));
    const csv = rows.map(row => row.map(value => '"' + String(value ?? "").replace(/"/g,'""') + '"').join(",")).join(String.fromCharCode(13, 10));
    const url = URL.createObjectURL(new Blob([csv], {type:"text/csv;charset=utf-8"}));
    const link = document.createElement("a");
    link.href = url;
    link.download = "brizz-store-orders.csv";
    link.click();
    URL.revokeObjectURL(url);
  }
  async function loadRequests() {
    $("pending-list").innerHTML = '<div class="panel muted">Loading pending deposits...</div>';
    try {
      const data = await request("/api/admin/wallet-pending");
      adminData.topups = data.requests || []; updateMetrics();
      if (!data.requests.length) {
        $("pending-list").innerHTML = '<div class="panel muted">No pending wallet top-ups. You are all caught up.</div>';
        return;
      }
      $("pending-list").innerHTML = data.requests.map((item) => {
        const note = item.payment_details || {};
        return '<article class="panel review-card" data-id="' + safe(item.id) + '">' +
          '<div class="review-head"><div><div class="eyebrow">' + safe(item.reference) + '</div><h3>NPR ' + Number(item.amount_npr).toLocaleString("en-IN") + '</h3><p class="muted">' + safe(item.user_email || item.user_id) + '</p><p class="review-date">Submitted ' + safe(dateLabel(item.created_at)) + '</p></div><span class="status">PENDING</span></div>' +
          '<p class="review-method">Payment method: <strong>' + safe(note.payment_method || "Not supplied") + '</strong></p>' +
          (item.proof_url ? '<a class="proof-link" href="' + safe(item.proof_url) + '" target="_blank" rel="noreferrer"><img src="' + safe(item.proof_url) + '" alt="Customer payment receipt">Open receipt ↗</a>' : '<p class="message">Receipt unavailable. Do not approve without checking evidence.</p>') +
          '<div class="review-actions"><button type="button" class="approve-button" data-action="approve" ' + (!item.proof_url ? "disabled" : "") + '>Approve & credit wallet</button><button type="button" class="reject-button" data-action="reject">Reject</button></div>' +
          '</article>';
      }).join("");
      document.querySelectorAll("[data-action]").forEach((button) => button.addEventListener("click", reviewRequest));
      applyAdminSearch();
    } catch (error) {
      $("pending-list").innerHTML = '<div class="panel muted">' + safe(error.message) + '</div>';
    }
  }

  function statusLabel(status) {
    return String(status || "pending").replace(/_/g, " ").toUpperCase();
  }
  async function loadResellers() {
    $("reseller-list").innerHTML='<div class="panel muted">Loading reseller applications...</div>';
    try {
      const data=await request("/api/admin/resellers");
      adminData.resellers = data.applications || [];
      if(!data.applications.length){$("reseller-list").innerHTML='<div class="panel muted">No pending reseller applications.</div>';return;}
      $("reseller-list").innerHTML=data.applications.map(item=>
        '<article class="panel review-card" data-reseller-id="'+safe(item.user_id)+'"><div class="review-head"><div><div class="eyebrow">RESELLER APPLICATION</div><h3>'+safe(item.display_name||"BRIZZ Member")+'</h3><p class="muted">'+safe(item.user_id)+'</p><p class="review-date">Applied '+safe(dateLabel(item.reseller_applied_at))+'</p></div><span class="status">PENDING</span></div><div class="review-actions"><button type="button" data-reseller-action="approve">Approve reseller</button><button type="button" data-reseller-action="reject">Reject</button></div></article>'
      ).join("");
      document.querySelectorAll("[data-reseller-action]").forEach(button=>button.addEventListener("click",reviewReseller));
      applyAdminSearch();
    } catch(error){$("reseller-list").innerHTML='<div class="panel muted">'+safe(error.message)+'</div>';}
  }
  async function reviewReseller(event){
    const card=event.currentTarget.closest("[data-reseller-id]");
    card.querySelectorAll("button").forEach(b=>b.disabled=true);
    try{
      await request("/api/admin/resellers",{user_id:card.dataset.resellerId,approve:event.currentTarget.dataset.resellerAction==="approve"},"POST");
      showMessage("Reseller application reviewed.",true); await loadResellers();
    }catch(error){showMessage(error.message);card.querySelectorAll("button").forEach(b=>b.disabled=false);}
  }
  async function loadOrders() {
    $("orders-list").innerHTML = '<div class="panel muted">Loading customer orders...</div>';
    try {
      const data = await request("/api/admin/orders");
      adminData.orders = data.orders || []; updateMetrics();
      if (!data.orders || !data.orders.length) {
        $("orders-list").innerHTML = '<div class="panel muted">No customer orders yet.</div>';
        return;
      }
      $("orders-list").innerHTML = data.orders.map((item) => {
        const lines = Array.isArray(item.items) ? item.items.map((line) =>
          safe(line.product) + " · " + safe(line.plan) + " × " + Number(line.quantity) + " — NPR " + (Number(line.price) * Number(line.quantity)).toLocaleString("en-IN")
        ).join("<br>") : "Order items unavailable";
        const status = safe(item.status || "pending");
        const actions = item.status === "pending"
          ? '<button type="button" data-order-status="payment_confirmed">Payment received</button><button type="button" data-order-status="cancelled">Cancel order</button>'
          : item.status === "payment_confirmed"
            ? '<button type="button" data-order-status="processing">Start processing</button><button type="button" data-order-status="cancelled">Cancel order</button>'
            : item.status === "processing"
              ? '<textarea class="delivery-input" data-delivery-content maxlength="5000" placeholder="Paste the customer\'s key / manual delivery details here. Required before marking delivered."></textarea><button type="button" data-order-status="delivered">Save key & mark delivered</button><button type="button" data-order-status="cancelled">Cancel order</button>'
              : "";
        return '<article class="panel order-card" data-order-id="' + safe(item.id) + '">' +
          '<div class="review-head"><div><div class="eyebrow">' + safe(item.order_id) + '</div><h3>NPR ' + Number(item.total_npr).toLocaleString("en-IN") + '</h3><p class="muted">' + safe(item.customer_name) + ' · ' + safe(item.customer_contact) + '</p></div><span class="status status-' + status + '">' + statusLabel(status) + '</span></div>' +
          '<div class="order-items">' + lines + '</div>' +
          '<div class="order-meta"><span>Payment: ' + safe(item.payment_preference) + '</span><span>Placed: ' + safe(dateLabel(item.created_at)) + '</span></div>' +
          (item.note ? '<p class="muted">Note: ' + safe(item.note) + '</p>' : '') +
          (item.delivered_content ? '<div class="delivery-saved"><strong>Saved delivery:</strong><pre>' + safe(item.delivered_content) + '</pre></div>' : '') +
          (actions ? '<div class="order-actions">' + actions + '</div>' : '') +
          '</article>';
      }).join("");
      document.querySelectorAll("[data-order-status]").forEach((button) => button.addEventListener("click", updateOrderStatus));
      applyAdminSearch();
    } catch (error) {
      $("orders-list").innerHTML = '<div class="panel muted">' + safe(error.message) + '</div>';
    }
  }
  async function updateOrderStatus(event) {
    const card = event.currentTarget.closest("[data-order-id]");
    const buttons = card.querySelectorAll("button");
    buttons.forEach((button) => button.disabled = true);
    try {
      const nextStatus = event.currentTarget.dataset.orderStatus;
      const deliveryContent = card.querySelector("[data-delivery-content]");
      if (nextStatus === "delivered" && (!deliveryContent || !deliveryContent.value.trim())) {
        showMessage("Paste the key or manual delivery details first.");
        buttons.forEach((button) => button.disabled = false);
        if (deliveryContent) deliveryContent.focus();
        return;
      }
      const result = await request("/api/admin/orders", { order_id: card.dataset.orderId, status: nextStatus, delivery_content: deliveryContent ? deliveryContent.value.trim() : "" }, "PATCH");
      showMessage(result.refunded ? "Order cancelled and wallet refund credited." : "Order status updated.", true);
      await loadOrders();
    } catch (error) {
      showMessage(error.message);
      buttons.forEach((button) => button.disabled = false);
    }
  }
  function activateAdminTab(tab) {
    activeTab = tab;
    document.querySelectorAll("[data-admin-tab]").forEach((button) => button.classList.toggle("active", button.dataset.adminTab === tab));
    $("orders-section").classList.toggle("hidden", tab !== "orders");
    $("wallet-section").classList.toggle("hidden", tab !== "wallet");
    $("resellers-section").classList.toggle("hidden", tab !== "resellers");
    if ($("admin-search")) $("admin-search").value = "";
    applyAdminSearch();
  }
  async function reloadDashboard() {
    await Promise.all([loadOrders(), loadRequests(), loadResellers()]);
  }
  async function reviewRequest(event) {
    const card = event.currentTarget.closest("[data-id]");
    const buttons = card.querySelectorAll("button");
    buttons.forEach((b) => b.disabled = true);
    const approve = event.currentTarget.dataset.action === "approve";
    try {
      await request("/api/admin/wallet-approve", { transaction_id: card.dataset.id, approve });
      showMessage(approve ? "Deposit approved and wallet credited." : "Deposit rejected.", true);
      await loadRequests();
    } catch (error) {
      showMessage(error.message);
      buttons.forEach((b) => b.disabled = false);
    }
  }
  async function init() {
    try {
      const response = await fetch("/api/wallet/config", { cache: "no-store" });
      const config = await response.json();
      if (!response.ok || !config.supabaseUrl || !config.supabaseAnonKey) throw new Error("Wallet backend is not configured.");
      supabase = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
      const current = await supabase.auth.getSession();
      if (current.data.session) {
        session = current.data.session;
        await revealAdmin();
      }
      supabase.auth.onAuthStateChange((_event, next) => {
        session = next;
        $("admin-auth").classList.toggle("hidden", Boolean(session));
        $("admin-panel").classList.toggle("hidden", !session);
        if (_event === "SIGNED_IN" && session) {
          Promise.resolve().then(() => revealAdmin());
        }
      });
    } catch (error) {
      $("admin-auth-message").textContent = error.message;
      $("login-button").disabled = true;
    }
    $("admin-google-signin").addEventListener("click", async () => {
      const button = $("admin-google-signin");
      button.disabled = true;
      $("admin-auth-message").textContent = "Opening Google sign-in...";
      try {
        const result = await supabase.auth.signInWithOAuth({
          provider: "google",
          options: { redirectTo: location.origin + "/admin" }
        });
        if (result.error) throw result.error;
      } catch (error) {
        $("admin-auth-message").textContent = error.message || "Google sign-in failed.";
        button.disabled = false;
      }
    });
    $("admin-login").addEventListener("submit", async (event) => {
      event.preventDefault();
      $("login-button").disabled = true;
      try {
        const result = await supabase.auth.signInWithPassword({ email: $("admin-email").value.trim(), password: $("admin-password").value });
        if (result.error) throw result.error;
        session = result.data.session;
        await revealAdmin();
      } catch (error) {
        $("admin-auth-message").textContent = error.message || "Sign in failed.";
      } finally { $("login-button").disabled = false; }
    });
    $("reload-requests").addEventListener("click", reloadDashboard);
    $("admin-search").addEventListener("input", applyAdminSearch);
    $("export-orders").addEventListener("click", exportOrders);
    document.querySelectorAll("[data-admin-tab]").forEach((button) => button.addEventListener("click", () => activateAdminTab(button.dataset.adminTab)));
    $("admin-signout").addEventListener("click", async () => { await supabase.auth.signOut(); session = null; $("admin-auth").classList.remove("hidden"); $("admin-panel").classList.add("hidden"); });
  }
  async function revealAdmin() {
    $("admin-auth").classList.add("hidden");
    $("admin-panel").classList.remove("hidden");
    $("admin-identity").textContent = session.user.email || "Signed in";
    await reloadDashboard();
  }
  document.addEventListener("DOMContentLoaded", init);
})();
