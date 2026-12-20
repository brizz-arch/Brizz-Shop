const { send, configReady, currentUser, db } = require("./_wallet");
const {
  normalizeMessage,
  normalizeSubject,
  normalizeCategory,
  normalizeReference
} = require("../support-domain");

function bodyOf(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") {
    try { return JSON.parse(req.body); } catch (_) { return null; }
  }
  return null;
}

async function linkedTelegramId(userId) {
  const rows = await db(
    "telegram_account_links?user_id=eq." + encodeURIComponent(userId) +
    "&select=telegram_user_id&limit=1"
  );
  const value = rows[0] && String(rows[0].telegram_user_id || "");
  return value && /^\d{1,24}$/.test(value) ? value : "";
}

async function customerTickets(userId, telegramUserId, reference) {
  let tickets = [];
  if (reference) {
    const rows = await db(
      "support_tickets?public_reference=eq." + encodeURIComponent(reference) +
      "&select=id,public_reference,user_id,telegram_user_id,subject,category,order_id,status,created_at,updated_at,last_message_at&limit=1"
    );
    const ticket = rows[0];
    if (!ticket || (ticket.user_id !== userId && (!telegramUserId || ticket.telegram_user_id !== telegramUserId))) return null;
    ticket.messages = await db(
      "support_messages?ticket_id=eq." + encodeURIComponent(ticket.id) +
      "&select=id,sender_type,body,created_at&order=created_at.asc&limit=200"
    );
    delete ticket.id;
    delete ticket.user_id;
    delete ticket.telegram_user_id;
    return ticket;
  }

  const requests = [
    db(
      "support_tickets?user_id=eq." + encodeURIComponent(userId) +
      "&select=id,public_reference,user_id,telegram_user_id,subject,category,order_id,status,created_at,updated_at,last_message_at" +
      "&order=last_message_at.desc&limit=50"
    )
  ];
  if (telegramUserId) {
    requests.push(db(
      "support_tickets?telegram_user_id=eq." + encodeURIComponent(telegramUserId) +
      "&select=id,public_reference,user_id,telegram_user_id,subject,category,order_id,status,created_at,updated_at,last_message_at" +
      "&order=last_message_at.desc&limit=50"
    ));
  }
  const sets = await Promise.all(requests);
  const unique = new Map();
  sets.flat().forEach(ticket => unique.set(ticket.id, ticket));
  tickets = Array.from(unique.values()).sort((a, b) => Date.parse(b.last_message_at || b.created_at) - Date.parse(a.last_message_at || a.created_at)).slice(0, 50);
  if (!tickets.length) return [];
  const ids = tickets.map(ticket => encodeURIComponent(ticket.id)).join(",");
  const messages = await db(
    "support_messages?ticket_id=in.(" + ids + ")" +
    "&select=id,ticket_id,sender_type,body,created_at&order=created_at.asc&limit=1000"
  );
  const byTicket = new Map();
  for (const message of messages) {
    if (!byTicket.has(message.ticket_id)) byTicket.set(message.ticket_id, []);
    byTicket.get(message.ticket_id).push(message);
  }
  return tickets.map(ticket => ({
    public_reference: ticket.public_reference,
    subject: ticket.subject,
    category: ticket.category,
    order_id: ticket.order_id,
    status: ticket.status,
    created_at: ticket.created_at,
    updated_at: ticket.updated_at,
    last_message_at: ticket.last_message_at,
    messages: byTicket.get(ticket.id) || []
  }));
}

async function notifyAdmin(ticket, text) {
  const token = process.env.BOT_TOKEN;
  const chatId = process.env.ADMIN_CHAT_ID;
  const storeUrl = String(process.env.STORE_URL || "https://brizz-store.vercel.app").replace(/\/$/, "");
  if (!token || !chatId) return;
  try {
    const response = await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: "BRIZZ STORE SUPPORT\n" + text + "\nTicket: " + ticket.public_reference +
          (storeUrl ? "\nOpen inbox: " + storeUrl + "/admin?view=support&ticket=" + encodeURIComponent(ticket.public_reference) : ""),
        disable_web_page_preview: true
      })
    });
    if (!response.ok) console.warn("BRIZZ support admin alert could not be delivered.");
  } catch (_) {
    console.warn("BRIZZ support admin alert could not be delivered.");
  }
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  res.setHeader("Vary", "Authorization");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  res.setHeader("Vary", "Authorization");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method !== "GET" && req.method !== "POST") return send(res, 405, { error: "Method not allowed." });
  if (!configReady()) return send(res, 503, { error: "Support is temporarily unavailable." });

  try {
    const user = await currentUser(req);
    if (!user) return send(res, 401, { error: "Please sign in to use customer support." });

    if (req.method === "GET") {
      let reference = "";
      try { if (req.query && req.query.reference) reference = normalizeReference(req.query.reference); }
      catch (error) { return send(res, 400, { error: error.message }); }
      const telegramUserId = await linkedTelegramId(user.id);
      const tickets = await customerTickets(user.id, telegramUserId, reference);
      if (reference && !tickets) return send(res, 404, { error: "Support ticket not found." });
      return send(res, 200, { tickets: reference ? [tickets] : tickets });
    }

    const body = bodyOf(req);
    if (!body) return send(res, 400, { error: "Invalid support request." });
    const message = normalizeMessage(body.message);
    if (body.reference) {
      const reference = normalizeReference(body.reference);
      const result = await db("rpc/add_brizz_support_message", {
        method: "POST",
        body: {
          p_public_reference: reference,
          p_sender_type: "customer",
          p_sender_user_id: user.id,
          p_sender_telegram_user_id: await linkedTelegramId(user.id) || null,
          p_message: message,
          p_source_update_id: null
        }
      });
      const ticket = result && result.ticket || {};
      if (ticket.public_reference && !result.duplicate) {
        await notifyAdmin(ticket, "A customer replied to a support ticket.");
      }
      return send(res, 201, { ok: true, reference });
    }

    const category = normalizeCategory(body.category);
    const subject = normalizeSubject(body.subject);
    const orderId = String(body.order_reference || "").trim();
    if (orderId && !/^[A-Za-z0-9_-]{5,40}$/.test(orderId)) {
      return send(res, 400, { error: "Enter a valid order reference or leave it blank." });
    }
    const telegramUserId = await linkedTelegramId(user.id);
    if (orderId) {
      const owned = await db(
        "store_orders?order_id=eq." + encodeURIComponent(orderId) +
        "&user_id=eq." + encodeURIComponent(user.id) + "&select=order_id&limit=1"
      );
      if (!owned.length) return send(res, 400, { error: "That order reference is not linked to your account." });
    }
    const result = await db("rpc/create_brizz_support_ticket", {
      method: "POST",
      body: {
        p_user_id: user.id,
        p_telegram_user_id: telegramUserId || null,
        p_telegram_username: null,
        p_category: category,
        p_subject: subject,
        p_message: message,
        p_order_id: orderId || null,
        p_source_update_id: null
      }
    });
    const ticket = result && result.ticket || result;
    if (ticket && ticket.public_reference) await notifyAdmin(ticket, "A customer opened a new support ticket.");
    return send(res, 201, { ok: true, reference: ticket && ticket.public_reference });
  } catch (error) {
    const message = String(error && error.message || "");
    if (/rate limit|too many/i.test(message)) return send(res, 429, { error: "You are sending support requests too quickly. Please try again later." });
    if (/ticket.*closed|not found|ownership|does not belong/i.test(message)) return send(res, 404, { error: "This support ticket is unavailable or can no longer be replied to." });
    console.error("BRIZZ customer support API failed:", message);
    return send(res, error && error.status >= 500 ? 502 : 400, { error: "Could not complete your support request. Please try again." });
  }
};
