(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  let supabase = null;
  let session = null;
  function showMessage(text, success) {
    $("admin-message").textContent = text || "";
    $("admin-message").classList.toggle("success", Boolean(success));
  }
  async function request(path, body) {
    const response = await fetch(path, {
      method: body ? "POST" : "GET",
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
  async function loadRequests() {
    $("pending-list").innerHTML = '<div class="panel muted">Loading pending deposits...</div>';
    try {
      const data = await request("/api/admin/wallet-pending");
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
    } catch (error) {
      $("pending-list").innerHTML = '<div class="panel muted">' + safe(error.message) + '</div>';
    }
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
      });
    } catch (error) {
      $("admin-auth-message").textContent = error.message;
      $("login-button").disabled = true;
    }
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
    $("reload-requests").addEventListener("click", loadRequests);
    $("admin-signout").addEventListener("click", async () => { await supabase.auth.signOut(); session = null; $("admin-auth").classList.remove("hidden"); $("admin-panel").classList.add("hidden"); });
  }
  async function revealAdmin() {
    $("admin-auth").classList.add("hidden");
    $("admin-panel").classList.remove("hidden");
    $("admin-identity").textContent = session.user.email || "Signed in";
    await loadRequests();
  }
  document.addEventListener("DOMContentLoaded", init);
})();
