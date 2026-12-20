(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  let supabase = null;
  let session = null;
  let adminData = { orders: [], topups: [], resellers: [], botUsers: [] };
  let activeTab = "orders";
  let couponData = [];
  let supportTickets = [];
  let selectedSupportReference = "";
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
    const sectionId = activeTab === "orders" ? "orders-section" : activeTab === "wallet" ? "wallet-section" : activeTab === "resellers" ? "resellers-section" : activeTab === "bot-users" ? "bot-users-section" : "coupons-section";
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

  async function loadCoupons() {
    $("coupons-list").innerHTML='<div class="panel muted">Loading coupon codes...</div>';
    try {
      const data=await request("/api/admin/coupons");
      couponData=data.coupons||[];
      if(!couponData.length){$("coupons-list").innerHTML='<div class="panel muted">No coupon codes yet. Create your first discount above.</div>';return;}
      $("coupons-list").innerHTML=couponData.map(c=>{
        const discount=c.discount_type==="percent"?Number(c.discount_value)+"% OFF":"NPR "+Number(c.discount_value).toLocaleString("en-IN")+" OFF";
        const perCustomer=c.max_uses===null?"Unlimited uses per customer":Number(c.max_uses)+" use"+(Number(c.max_uses)===1?"":"s")+" per customer";
        const usage=Number(c.used_count||0)+" successful purchase"+(Number(c.used_count)===1?"":"s");
        let expiry="No expiry";
        if(c.expires_at){
          const remaining=Date.parse(c.expires_at)-Date.now();
          expiry=remaining<=0?"Expired":(Math.ceil(remaining/86400000)+" day"+(Math.ceil(remaining/86400000)===1?"":"s")+" left · expires "+dateLabel(c.expires_at));
        }
        return '<article class="panel coupon-admin-card"><div class="review-head"><div><div class="eyebrow">SHARED COUPON CODE</div><h3 class="coupon-code-title">'+safe(c.code)+'</h3><p class="muted">'+safe(discount)+' · Minimum NPR '+Number(c.min_order_npr||0).toLocaleString("en-IN")+'</p><p class="review-date">'+safe(perCustomer)+' · '+safe(usage)+'</p><p class="review-date">'+safe(expiry)+'</p></div><span class="status">'+(c.is_active?'ACTIVE':'PAUSED')+'</span></div><div class="coupon-admin-actions"><button type="button" class="ghost-button" data-coupon-edit="'+safe(c.id)+'">Edit limits / days</button><button type="button" class="ghost-button" data-coupon-toggle="'+safe(c.id)+'" data-active="'+String(Boolean(c.is_active))+'">'+(c.is_active?'Pause coupon':'Activate coupon')+'</button></div></article>';
      }).join("");
      document.querySelectorAll("[data-coupon-toggle]").forEach(button=>button.addEventListener("click",toggleCoupon));
      document.querySelectorAll("[data-coupon-edit]").forEach(button=>button.addEventListener("click",editCoupon));
      applyAdminSearch();
    }catch(error){$("coupons-list").innerHTML='<div class="panel muted">'+safe(error.message)+'</div>';}
  }
  async function toggleCoupon(event){
    const button=event.currentTarget;button.disabled=true;
    try{
      await request("/api/admin/coupons",{id:button.dataset.couponToggle,is_active:button.dataset.active!=="true"},"PATCH");
      showMessage("Coupon status updated.",true);await loadCoupons();
    }catch(error){showMessage(error.message);button.disabled=false;}
  }
  async function editCoupon(event){
    const button=event.currentTarget;
    const coupon=couponData.find(item=>item.id===button.dataset.couponEdit);
    if(!coupon)return;
    const uses=window.prompt("Maximum uses for EACH customer (leave blank for unlimited):",coupon.max_uses==null?"":String(coupon.max_uses));
    if(uses===null)return;
    const currentDays=coupon.validity_days==null?(coupon.expires_at?String(Math.max(1,Math.ceil((Date.parse(coupon.expires_at)-Date.now())/86400000))):""):String(coupon.validity_days);
    const days=window.prompt("Coupon validity in days from now (leave blank for no expiry):",currentDays);
    if(days===null)return;
    if((uses.trim()&&(!Number.isInteger(Number(uses))||Number(uses)<1))||(days.trim()&&(!Number.isInteger(Number(days))||Number(days)<1||Number(days)>3650))){
      showMessage("Enter a positive whole number for uses and 1–3650 days for validity.");return;
    }
    button.disabled=true;
    try{
      await request("/api/admin/coupons",{id:coupon.id,max_uses:uses.trim()?Number(uses):null,duration_days:days.trim()?Number(days):null},"PATCH");
      showMessage("Coupon limits and validity updated.",true);await loadCoupons();
    }catch(error){showMessage(error.message);button.disabled=false;}
  }
  async function createCoupon(event){
    event.preventDefault();
    const button=$("coupon-create-button");button.disabled=true;
    const value={
      code:$("coupon-new-code").value.trim().toUpperCase(),
      discount_type:$("coupon-new-type").value,
      discount_value:Number($("coupon-new-value").value),
      min_order_npr:Number($("coupon-new-min").value||0),
      max_discount_npr:$("coupon-new-cap").value||null,
      max_uses:$("coupon-new-uses").value||null,
      starts_at:$("coupon-new-start").value?new Date($("coupon-new-start").value).toISOString():null,
      duration_days:$("coupon-new-days").value||null
    };
    try{
      await request("/api/admin/coupons",value,"POST");
      $("coupon-create-form").reset();$("coupon-new-min").value="0";
      showMessage("Shared coupon created. Every customer has their own usage allowance.",true);await loadCoupons();
    }catch(error){showMessage(error.message);}
    finally{button.disabled=false;}
  }
  async function loadBotUsers() {
    $("bot-users-list").innerHTML = '<div class="panel muted">Loading Telegram users...</div>';
    try {
      const data = await request("/api/admin/bot-users");
      adminData.botUsers = data.users || [];
      const users = adminData.botUsers;
      const banned = users.filter(user => user.is_banned).length;
      $("bot-user-summary").innerHTML = '<span><strong>' + users.length + '</strong> tracked users</span><span><strong>' + banned + '</strong> banned</span><span><strong>' + (users.length - banned) + '</strong> active</span>';
      if (!users.length) {
        $("bot-users-list").innerHTML = '<div class="panel muted">No Telegram users yet. Users will appear here after they message the BRIZZ bot.</div>';
        applyAdminSearch();
        return;
      }
      $("bot-users-list").innerHTML = users.map(user => {
        const username = user.username ? '@' + safe(user.username.replace(/^@/, '')) : 'No Telegram username';
        const displayName = user.display_name || ([user.first_name, user.last_name].filter(Boolean).join(' ') || 'Telegram user');
        const isOwner = user.role === 'owner';
        const role = user.role || 'user';
        const status = isOwner ? 'OWNER' : (user.is_banned ? 'BANNED' : 'ACTIVE');
        const roleBadge = '<span class="bot-role-badge bot-role-' + safe(role) + '">' + safe(role.toUpperCase()) + '</span>';
        return '<article class="panel bot-user-card" data-telegram-user-id="' + safe(user.telegram_user_id) + '">' +
          '<div class="bot-user-main"><div class="bot-user-avatar">' + safe((user.first_name || user.username || 'T').slice(0,1).toUpperCase()) + '</div><div class="bot-user-identity"><div class="bot-user-username">' + safe(username) + '</div><h3>' + safe(displayName) + '</h3><p class="muted">Telegram ID: <code>' + safe(user.telegram_user_id) + '</code></p></div><div class="bot-user-badges">' + roleBadge + '<span class="bot-user-status ' + (user.is_banned ? 'is-banned' : 'is-active') + '">' + status + '</span></div></div>' +
          '<div class="bot-user-meta"><span>First seen <strong>' + safe(dateLabel(user.first_seen_at)) + '</strong></span><span>Last active <strong>' + safe(dateLabel(user.last_seen_at)) + '</strong></span><span>Interactions <strong>' + Number(user.interaction_count || 0).toLocaleString() + '</strong></span></div>' +
          (user.is_banned ? '<p class="bot-ban-reason">Reason: ' + safe(user.ban_reason || 'No reason provided') + ' · Banned ' + safe(dateLabel(user.banned_at)) + '</p>' : '') +
          (isOwner ? '<p class="muted">Protected owner account · ban controls disabled</p>' : '<div class="bot-user-actions">' + (user.is_banned ? '<button type="button" class="unban-user-button" data-user-action="unban">Unban user</button>' : '<button type="button" class="ban-user-button" data-user-action="ban">Ban user</button>') + '</div>') +
          '</article>';
      }).join('');
      document.querySelectorAll('[data-user-action]').forEach(button => button.addEventListener('click', updateBotUserStatus));
      applyAdminSearch();
    } catch (error) {
      $("bot-users-list").innerHTML = '<div class="panel muted">' + safe(error.message) + '</div>';
    }
  }
  async function updateBotUserStatus(event) {
    const button = event.currentTarget;
    const card = button.closest('[data-telegram-user-id]');
    const ban = button.dataset.userAction === 'ban';
    const reason = ban ? (window.prompt('Reason for banning this Telegram user (optional):') || '') : '';
    if (ban && !window.confirm('Ban this Telegram user from using the BRIZZ bot?')) return;
    if (!ban && !window.confirm('Restore this user\'s access to the BRIZZ bot?')) return;
    button.disabled = true;
    try {
      await request('/api/admin/bot-users', {
        telegram_user_id: card.dataset.telegramUserId,
        is_banned: ban,
        ban_reason: reason
      }, 'POST');
      showMessage(ban ? 'Telegram user banned. Their bot access is blocked.' : 'Telegram user unbanned.', true);
      await loadBotUsers();
    } catch (error) {
      showMessage(error.message);
      button.disabled = false;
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
    $("bot-users-section").classList.toggle("hidden", tab !== "bot-users");
    $("coupons-section").classList.toggle("hidden", tab !== "coupons");
    $("support-section").classList.toggle("hidden", tab !== "support");
    if ($("admin-search")) $("admin-search").value = "";
    applyAdminSearch();
  }

  function supportLabel(value) {
    return String(value || "").replace(/_/g, " ").replace(/\b\w/g, letter => letter.toUpperCase());
  }
  async function loadSupportTickets() {
    const container = $("support-ticket-list");
    if (!container) return;
    container.innerHTML = '<div class="panel muted">Loading support tickets...</div>';
    const params = new URLSearchParams();
    const status = $("support-status-filter") && $("support-status-filter").value;
    const category = $("support-category-filter") && $("support-category-filter").value;
    if (status) params.set("status", status);
    if (category) params.set("category", category);
    try {
      const data = await request("/api/admin/support" + (params.toString() ? "?" + params.toString() : ""));
      supportTickets = data.tickets || [];
      if (!supportTickets.length) {
        container.innerHTML = '<div class="panel muted">No support tickets match these filters.</div>';
        return;
      }
      container.innerHTML = supportTickets.map(ticket => {
        const identity = ticket.telegram_username ? "@" + ticket.telegram_username :
          (ticket.telegram_user_id ? "Telegram customer" : "Website customer");
        return '<button type="button" class="support-ticket-card ' +
          (selectedSupportReference === ticket.public_reference ? "active" : "") +
          '" data-open-support="' + safe(ticket.public_reference) + '">' +
          '<div class="support-ticket-card-top"><strong>' + safe(ticket.subject) + '</strong><span class="support-status status-' +
          safe(ticket.status) + '">' + safe(supportLabel(ticket.status)) + '</span></div>' +
          '<small>' + safe(ticket.public_reference) + ' · ' + safe(supportLabel(ticket.category)) + '</small>' +
          '<small>' + safe(identity) + (ticket.order_id ? ' · ' + safe(ticket.order_id) : '') + '</small>' +
          '<small class="muted">Updated ' + safe(dateLabel(ticket.last_message_at || ticket.updated_at)) + '</small>' +
          '</button>';
      }).join("");
      applyAdminSearch();
      if (selectedSupportReference && supportTickets.some(item => item.public_reference === selectedSupportReference)) {
        const active = container.querySelector('[data-open-support="' + selectedSupportReference + '"]');
        if (active) active.classList.add("active");
      }
    } catch (error) {
      container.innerHTML = '<div class="panel muted">' + safe(error.message || "Could not load support tickets.") + '</div>';
    }
  }
  async function openSupportTicket(reference) {
    if (!reference) return;
    selectedSupportReference = reference;
    const detail = $("support-ticket-detail");
    $("support-ticket-title").textContent = "Loading ticket...";
    $("support-ticket-meta").textContent = reference;
    $("support-ticket-thread").innerHTML = "";
    $("support-reply-form").classList.add("hidden");
    $("support-status-controls").classList.add("hidden");
    try {
      const data = await request("/api/admin/support?reference=" + encodeURIComponent(reference));
      const ticket = data.ticket;
      if (!ticket) throw new Error("Support ticket not found.");
      selectedSupportReference = ticket.public_reference;
      $("support-ticket-title").textContent = ticket.subject;
      $("support-ticket-meta").textContent = [
        ticket.public_reference,
        supportLabel(ticket.category),
        supportLabel(ticket.status),
        ticket.order_id ? "Order " + ticket.order_id : "",
        ticket.telegram_username ? "@" + ticket.telegram_username :
          (ticket.telegram_user_id ? "Telegram customer" : "Website customer"),
        "Opened " + dateLabel(ticket.created_at),
        "Updated " + dateLabel(ticket.last_message_at || ticket.updated_at)
      ].filter(Boolean).join(" · ");
      const messages = Array.isArray(ticket.messages) ? ticket.messages : [];
      $("support-ticket-thread").innerHTML = messages.map(item => {
        const sender = item.sender_type === "admin" ? "BRIZZ STORE admin" :
          (item.sender_telegram_user_id ? "Customer · Telegram" : "Customer · Website");
        return '<article class="support-message ' + (item.sender_type === "admin" ? "from-admin" : "from-customer") + '">' +
          '<div class="support-message-head"><strong>' + safe(sender) + '</strong><small>' +
          safe(dateLabel(item.created_at)) + '</small></div><p>' + safe(item.body).replace(/\n/g, "<br>") + '</p></article>';
      }).join("") || '<p class="muted">No messages in this ticket.</p>';
      $("support-reply-form").classList.toggle("hidden", ticket.status === "closed");
      $("support-status-controls").classList.remove("hidden");
      $("support-status-update").value = ticket.status;
      $("support-detail-message").textContent = "";
      await loadSupportTickets();
    } catch (error) {
      $("support-ticket-title").textContent = "Could not open ticket";
      $("support-ticket-meta").textContent = error.message || "Refresh the inbox and try again.";
    }
  }
  async function sendSupportReply(event) {
    event.preventDefault();
    if (!selectedSupportReference) return;
    const button = $("support-send-reply");
    const message = $("support-reply-message").value.trim();
    if (!message) return;
    button.disabled = true;
    $("support-detail-message").textContent = "Sending reply...";
    try {
      await request("/api/admin/support", { reference: selectedSupportReference, message }, "POST");
      $("support-reply-message").value = "";
      $("support-detail-message").textContent = "Reply sent. Telegram customers are notified when their account is linked.";
      $("support-detail-message").classList.add("success");
      await openSupportTicket(selectedSupportReference);
    } catch (error) {
      $("support-detail-message").textContent = error.message || "Could not send reply.";
    } finally {
      button.disabled = false;
    }
  }
  async function saveSupportStatus() {
    if (!selectedSupportReference) return;
    const button = $("support-save-status");
    button.disabled = true;
    $("support-detail-message").textContent = "Updating ticket status...";
    try {
      await request("/api/admin/support", {
        reference: selectedSupportReference,
        status: $("support-status-update").value
      }, "PATCH");
      $("support-detail-message").textContent = "Ticket status updated.";
      $("support-detail-message").classList.add("success");
      await openSupportTicket(selectedSupportReference);
    } catch (error) {
      $("support-detail-message").textContent = error.message || "Could not update ticket status.";
    } finally {
      button.disabled = false;
    }
  }

  async function loadMaintenance() {
    const button=$("maintenance-toggle"), status=$("maintenance-status");
    if(!button)return;
    button.disabled=true;button.textContent="Loading setting…";
    try{
      const data=await request("/api/maintenance");
      const enabled=Boolean(data.enabled);
      button.dataset.enabled=String(enabled);
      button.textContent=enabled?"Disable maintenance mode":"Enable maintenance mode";
      status.textContent=enabled?"MAINTENANCE ON":"STORE ONLINE";
      status.style.color=enabled?"#f09aa2":"#79d9a4";
      $("maintenance-message").textContent="";
    }catch(error){button.textContent="Could not load";$("maintenance-message").textContent=error.message;}
    finally{button.disabled=false;}
  }
  async function toggleMaintenance(){
    const button=$("maintenance-toggle"), enabling=button.dataset.enabled!=="true";
    if(!window.confirm(enabling?"Enable maintenance mode? Customers will see the maintenance screen.":"Disable maintenance mode and reopen the store?"))return;
    button.disabled=true;
    try{
      await request("/api/maintenance",{enabled:enabling},"PATCH");
      button.dataset.enabled=String(enabling);
      button.textContent=enabling?"Disable maintenance mode":"Enable maintenance mode";
      $("maintenance-status").textContent=enabling?"MAINTENANCE ON":"STORE ONLINE";
      $("maintenance-status").style.color=enabling?"#f09aa2":"#79d9a4";
      $("maintenance-message").textContent=enabling?"Maintenance mode is enabled.":"Store is live again.";
      $("maintenance-message").classList.add("success");
    }catch(error){$("maintenance-message").textContent=error.message;}
    finally{button.disabled=false;}
  }
  async function reloadDashboard() {
    await Promise.all([loadOrders(), loadRequests(), loadResellers(), loadBotUsers(), loadCoupons(), loadMaintenance()]);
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
    $("login-button").disabled = true;
    $("admin-google-signin").disabled = true;
    try {
      if (!window.brizzAuth || typeof window.brizzAuth.bootstrap !== "function") {
        throw new Error("BRIZZ authentication could not start. Refresh the page and try again.");
      }
      const auth = await window.brizzAuth.bootstrap();
      supabase = auth.client;
      if (!supabase || !supabase.auth) throw new Error("Supabase authentication did not initialize. Please refresh.");
      const current = await supabase.auth.getSession();
      if (current.error) throw current.error;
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
      $("login-button").disabled = false;
      $("admin-google-signin").disabled = false;
    } catch (error) {
      $("admin-auth-message").textContent = error.message || "Authentication initialization failed.";
      $("login-button").disabled = true;
      $("admin-google-signin").disabled = true;
      return;
    }
    $("admin-google-signin").addEventListener("click", async () => {
      const button = $("admin-google-signin");
      if (!supabase || !supabase.auth) {
        $("admin-auth-message").textContent = "Authentication is still initializing. Refresh and try again.";
        return;
      }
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
      if (!supabase || !supabase.auth) {
        $("admin-auth-message").textContent = "Authentication is not ready. Refresh and try again.";
        return;
      }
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
    $("maintenance-toggle").addEventListener("click", toggleMaintenance);
    $("maintenance-refresh").addEventListener("click", loadMaintenance);
    $("coupon-create-form").addEventListener("submit", createCoupon);
    $("coupon-new-type").addEventListener("change",()=>{$("coupon-new-value").max=$("coupon-new-type").value==="percent"?"100":"";$("coupon-new-cap").disabled=$("coupon-new-type").value==="fixed";if($("coupon-new-cap").disabled)$("coupon-new-cap").value="";});
    $("admin-search").addEventListener("input", applyAdminSearch);
    $("support-refresh").addEventListener("click", loadSupportTickets);
    $("support-status-filter").addEventListener("change", loadSupportTickets);
    $("support-category-filter").addEventListener("change", loadSupportTickets);
    $("support-ticket-list").addEventListener("click", (event) => {
      const button = event.target.closest("[data-open-support]");
      if (button) openSupportTicket(button.dataset.openSupport);
    });
    $("support-reply-form").addEventListener("submit", sendSupportReply);
    $("support-save-status").addEventListener("click", saveSupportStatus);
    $("export-orders").addEventListener("click", exportOrders);
    document.querySelectorAll("[data-admin-tab]").forEach((button) => button.addEventListener("click", () => activateAdminTab(button.dataset.adminTab)));
    $("admin-signout").addEventListener("click", async () => { if (!supabase || !supabase.auth) return; await supabase.auth.signOut(); session = null; $("admin-auth").classList.remove("hidden"); $("admin-panel").classList.add("hidden"); });
  }
  async function revealAdmin() {
    $("admin-auth").classList.add("hidden");
    $("admin-panel").classList.remove("hidden");
    $("admin-identity").textContent = session.user.email || "Signed in";
    await reloadDashboard();
    const params = new URLSearchParams(location.search);
    if (params.get("view") === "support") {
      activateAdminTab("support");
      if (params.get("ticket")) await openSupportTicket(params.get("ticket"));
    }
  }
  document.addEventListener("DOMContentLoaded", init);
})();
