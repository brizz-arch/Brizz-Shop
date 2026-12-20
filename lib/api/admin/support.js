const { send, configReady, currentUser, isAdmin, db } = require("../_wallet");
const { normalizeMessage, normalizeReference, normalizeCategory, SUPPORT_STATUSES, canTransition } = require("../../support-domain");

function bodyOf(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") {
    try { return JSON.parse(req.body); } catch (_) { return null; }
  }
  return null;
}

async function findTicket(reference) {
  const rows = await db(
    "support_tickets?public_reference=eq." + encodeURIComponent(reference) +
    "&select=id,public_reference,user_id,telegram_user_id,telegram_username,category,subject,order_id,status,created_at,updated_at,last_message_at&limit=1"
  );
  return rows[0] || null;
}

async function notifyTelegramCustomer(ticket, message, status) {
  if (!ticket.telegram_user_id || !process.env.BOT_TOKEN) return false;
  const lines = ["BRIZZ STORE SUPPORT", "Ticket: " + ticket.public_reference];
  if (status) lines.push("Status: " + status.replace(/_/g, " "));
  if (message) lines.push("", "Admin reply:", message, "", "Reply in Telegram with: /support " + ticket.public_reference + " Your reply");
  try {
    const response = await fetch("https://api.telegram.org/bot" + process.env.BOT_TOKEN + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: ticket.telegram_user_id, text: lines.join("\n"), disable_web_page_preview: true })
    });
    const result = await response.json().catch(() => ({}));
    return Boolean(response.ok && result.ok);
  } catch (_) {
    return false;
  }
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  res.setHeader("Vary", "Authorization");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (!["GET", "POST", "PATCH"].includes(req.method)) return send(res, 405, { error: "Method not allowed." });
  if (!configReady()) return send(res, 503, { error: "Support inbox is temporarily unavailable." });

  try {
    const user = await currentUser(req);
    if (!user) return send(res, 401, { error: "Please sign in again." });
    if (!isAdmin(user)) return send(res, 403, { error: "Admin access required." });

    if (req.method === "GET") {
      const reference = req.query && req.query.reference ? normalizeReference(req.query.reference) : "";
      if (reference) {
        const ticket = await findTicket(reference);
        if (!ticket) return send(res, 404, { error: "Support ticket not found." });
        ticket.messages = await db(
          "support_messages?ticket_id=eq." + encodeURIComponent(ticket.id) +
          "&select=id,sender_type,sender_user_id,sender_telegram_user_id,body,created_at&order=created_at.asc&limit=500"
        );
        return send(res, 200, { ticket });
      }

      const status = String(req.query && req.query.status || "").trim();
      const category = String(req.query && req.query.category || "").trim();
      if (status && !SUPPORT_STATUSES.includes(status)) return send(res, 400, { error: "Choose a valid ticket status." });
      if (category) {
        try { normalizeCategory(category); }
        catch (error) { return send(res, 400, { error: error.message }); }
      }
      let path = "support_tickets?select=id,public_reference,user_id,telegram_user_id,telegram_username,category,subject,order_id,status,created_at,updated_at,last_message_at&order=last_message_at.desc&limit=100";
      if (status && SUPPORT_STATUSES.includes(status)) path += "&status=eq." + encodeURIComponent(status);
      if (category) path += "&category=eq." + encodeURIComponent(category);
      const tickets = await db(path);
      return send(res, 200, { tickets: tickets || [] });
    }

    const body = bodyOf(req);
    if (!body) return send(res, 400, { error: "Invalid support request." });
    const reference = normalizeReference(body.reference);
    const ticket = await findTicket(reference);
    if (!ticket) return send(res, 404, { error: "Support ticket not found." });

    if (req.method === "POST") {
      const message = normalizeMessage(body.message);
      await db("rpc/add_brizz_support_message", {
        method: "POST",
        body: {
          p_public_reference: reference,
          p_sender_type: "admin",
          p_sender_user_id: user.id,
          p_sender_telegram_user_id: null,
          p_message: message,
          p_source_update_id: null
        }
      });
      const notified = await notifyTelegramCustomer(ticket, message, "waiting_customer");
      return send(res, 200, { ok: true, telegram_notified: notified });
    }

    const nextStatus = String(body.status || "");
    if (!SUPPORT_STATUSES.includes(nextStatus)) return send(res, 400, { error: "Choose a valid ticket status." });
    if (nextStatus === ticket.status) return send(res, 200, { ok: true, ticket, unchanged: true, telegram_notified: false });
    if (!canTransition(ticket.status, nextStatus)) {
      return send(res, 409, { error: "This ticket cannot move from " + ticket.status + " to " + nextStatus + "." });
    }
    const updated = await db(
      "support_tickets?id=eq." + encodeURIComponent(ticket.id) +
      "&status=eq." + encodeURIComponent(ticket.status),
      {
        method: "PATCH",
        body: { status: nextStatus, updated_at: new Date().toISOString() },
        prefer: "return=representation"
      }
    );
    if (!updated.length) return send(res, 409, { error: "This ticket changed. Refresh the inbox and try again." });
    const notified = await notifyTelegramCustomer(ticket, "", nextStatus);
    return send(res, 200, { ok: true, ticket: updated[0], telegram_notified: notified });
  } catch (error) {
    const message = String(error && error.message || "");
    if (message.includes("BRIZZ support reference")) return send(res, 400, { error: message });
    console.error("BRIZZ admin support API failed:", message);
    return send(res, error && error.status >= 500 ? 502 : 400, { error: "Could not complete the support inbox request." });
  }
};
