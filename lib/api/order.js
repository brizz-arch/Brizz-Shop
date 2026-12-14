const crypto = require("crypto");
const catalog = require("../../catalog.json");
const { currentUser } = require("./_wallet");
const { getIdempotencyKey, webOrderId } = require("./_checkout-idempotency");

function send(res, status, data) {
  // Use the native Node response API; setHeader() does not return the response.
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  return res.end(JSON.stringify(data));
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, function (character) {
    return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character];
  });
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });
  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch (_) { return send(res, 400, { error: "Invalid order data." }); }
  }
  if (!body || typeof body !== "object") return send(res, 400, { error: "Invalid order data." });

  // Every website order must belong to an authenticated customer so it appears
  // in that customer's dashboard history. Never create anonymous orphan orders.
  const customerUser = await currentUser(req);
  if (!customerUser) {
    return send(res, 401, { error: "Sign in to your BRIZZ account before placing an order so it appears in My Orders." });
  }
 
  const idempotencyKey = getIdempotencyKey(req);
  if (!idempotencyKey) return send(res, 400, { error: "Checkout session expired. Please submit your order again." });
  const orderId = webOrderId(idempotencyKey);
  const supabaseUrl = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!supabaseUrl || !serviceKey) {
    return send(res, 503, { error: "Order storage is not configured. Please contact BRIZZ STORE support." });
  }

  async function existingOrderByKey() {
    const response = await fetch(
      supabaseUrl + "/rest/v1/store_orders?checkout_idempotency_key=eq." + encodeURIComponent(idempotencyKey) +
      "&select=order_id,user_id,total_npr,status",
      { headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey } }
    );
    if (!response.ok) throw new Error("Could not verify the previous checkout.");
    const rows = await response.json();
    return Array.isArray(rows) ? rows[0] || null : null;
  }

  async function replyWithExistingOrder(existing) {
    if (String(existing.user_id || "") !== String(customerUser.id)) {
      return send(res, 409, { error: "This checkout reference belongs to another account." });
    }
    return send(res, 200, {
      ok: true,
      orderId: existing.order_id,
      total: Number(existing.total_npr || 0),
      orderSaved: true,
      notificationSent: false,
      idempotentReplay: true,
      status: existing.status
    });
  }

  try {
    const existing = await existingOrderByKey();
    if (existing) return await replyWithExistingOrder(existing);
  } catch (error) {
    console.error("BRIZZ checkout idempotency lookup failed:", error.message);
    return send(res, 503, { error: "Could not verify your previous order. Please retry without changing the checkout." });
  }

  const name = String(body.name || "").trim().slice(0, 60);
  const contact = String(body.contact || "").trim().slice(0, 80);
  const payment = String(body.payment || "").trim().slice(0, 40);
  const note = String(body.note || "").trim().slice(0, 300);
  if (name.length < 2 || contact.length < 3 || !payment) {
    return send(res, 400, { error: "Please enter your name, contact and payment preference." });
  }
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 12) {
    return send(res, 400, { error: "Your cart is empty or contains too many items." });
  }

  const containsFreeFire = body.items.some((item) => String(item && item.productId || "") === "free-fire-topup");
  if (containsFreeFire && note.length < 5) {
    return send(res, 400, { error: "Enter your Free Fire Player ID in the order note." });
  }

  const items = [];
  let total = 0;
  for (const requested of body.items) {
    const product = catalog.products.find((entry) => entry.id === String(requested.productId || ""));
    const variant = product && Array.isArray(product.variants)
      ? product.variants.find((entry) => entry.id === String(requested.variantId || ""))
      : null;
    const quantity = Number(requested.quantity);
    if (!product || !variant || !Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
      return send(res, 400, { error: "One of the selected plans is invalid. Please refresh your cart." });
    }
    total += variant.price * quantity;
    items.push({ product: product.name, plan: variant.label, price: variant.price, quantity: quantity });
  }

  let discount = 0;
  let couponCode = "";
  if (body.couponCode) {
    const base = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
    if (!base || !key) return send(res,503,{error:"Coupon service is not configured."});
    try {
      const claim = await fetch(base + "/rest/v1/rpc/claim_brizz_coupon", {
        method:"POST", headers:{apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json"},
        body:JSON.stringify({p_code:String(body.couponCode).trim().toUpperCase(),p_user_id:customerUser?customerUser.id:null,p_order_id:orderId,p_subtotal_npr:total,p_customer_key:customerUser?"user:"+customerUser.id:"contact:"+crypto.createHash("md5").update(contact.trim().toLowerCase()).digest("hex")})
      });
      const claimed = await claim.json().catch(()=>({}));
      if(!claim.ok) return send(res,400,{error:claimed.message||"This coupon cannot be applied."});
      discount=Number(claimed.discount_npr||0); total=Number(claimed.total_npr||total); couponCode=String(claimed.code||"");
    } catch(error) { return send(res,502,{error:"Could not reserve this coupon. Please try again."}); }
  }
  if (total >= 1100 && body.highValueConfirmed !== true) {
    if (couponCode) {
      const base = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
      const key = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
      if (base && key) {
        await fetch(base + "/rest/v1/rpc/release_brizz_coupon", {
          method: "POST",
          headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" },
          body: JSON.stringify({ p_order_id: orderId })
        }).catch(() => {});
      }
    }
    return send(res, 428, {
      confirmationRequired: true,
      total_npr: total,
      message: "Please confirm this order twice before submitting."
    });
  }

  let orderSaved = false;
  // Orders must be persisted before they can be acknowledged to a customer.
  // Never expose the service key to the browser or silently accept an unrecorded order.

  {
    try {
      const saved = await fetch(supabaseUrl + "/rest/v1/store_orders", {
        method: "POST",
        headers: {
          apikey: serviceKey,
          Authorization: "Bearer " + serviceKey,
          "Content-Type": "application/json",
          Prefer: "return=minimal"
        },
        body: JSON.stringify({
          order_id: orderId,
          checkout_idempotency_key: idempotencyKey,
          user_id: customerUser.id,
          customer_name: name,
          customer_contact: contact,
          payment_preference: payment,
          note: note || null,
          items: items,
          total_npr: total,
          subtotal_npr: total + discount,
          discount_npr: discount,
          coupon_code: couponCode || null,
          status: "pending"
        })
      });
      if (!saved.ok) {
        const detail = await saved.text();
        console.error("BRIZZ order database insert failed:", detail.slice(0, 500));
        try {
          const existing = await existingOrderByKey();
          if (existing) return await replyWithExistingOrder(existing);
        } catch (_) {}
        if(couponCode) await fetch(supabaseUrl+"/rest/v1/rpc/release_brizz_coupon",{method:"POST",headers:{apikey:serviceKey,Authorization:"Bearer "+serviceKey,"Content-Type":"application/json"},body:JSON.stringify({p_order_id:orderId})}).catch(()=>{});
        return send(res, 503, { error: "Your order could not be saved. Retry the same checkout; it will not create a duplicate order." });
      }
      orderSaved = true;
    } catch (error) {
      console.error("BRIZZ order database unavailable:", error && error.message);
      try {
        const existing = await existingOrderByKey();
        if (existing) return await replyWithExistingOrder(existing);
      } catch (_) {}
      if(couponCode) await fetch(supabaseUrl+"/rest/v1/rpc/release_brizz_coupon",{method:"POST",headers:{apikey:serviceKey,Authorization:"Bearer "+serviceKey,"Content-Type":"application/json"},body:JSON.stringify({p_order_id:orderId})}).catch(()=>{});
      return send(res, 503, { error: "The order service is temporarily unavailable. Retry the same checkout; it will not create a duplicate order." });
    }
  }

  const token = process.env.BOT_TOKEN;
  const adminChatId = process.env.ADMIN_CHAT_ID;
  if (!token || !adminChatId) {
    if (orderSaved) return send(res, 200, { ok: true, orderId: orderId, total: total, orderSaved: true, notificationSent: false });
    return send(res, 503, { error: "Order notifications are not configured yet. Please contact BRIZZ STORE on Telegram." });
  }

  const lines = items.map((item) => "• " + escapeHtml(item.product) + " — " + escapeHtml(item.plan) + " × " + item.quantity + " = NPR " + (item.price * item.quantity).toLocaleString("en-IN"));
  const message = [
    "<b>NEW BRIZZ STORE ORDER</b>",
    "<b>Reference:</b> " + escapeHtml(orderId),
    "<b>Customer:</b> " + escapeHtml(name),
    "<b>Contact:</b> " + escapeHtml(contact),
    "<b>Payment preference:</b> " + escapeHtml(payment),
    "",
    "<b>Items</b>",
    lines.join("\n"),
    "",
    ...(couponCode ? ["<b>Coupon:</b> " + escapeHtml(couponCode), "<b>Discount:</b> NPR " + discount.toLocaleString("en-IN")] : []),
    "<b>Total: NPR " + total.toLocaleString("en-IN") + "</b>",
    note ? "<b>Note:</b> " + escapeHtml(note) : "",
    "",
    "<i>Payment is not collected by the website. Check your receiving account before confirming it.</i>"
  ].filter(Boolean).join("\n");

  try {
    const telegramResponse = await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: adminChatId,
        text: message,
        parse_mode: "HTML",
        disable_web_page_preview: true,
        ...(orderSaved ? {
          reply_markup: {
            inline_keyboard: [[{
              text: "✓ I verified the payment",
              callback_data: "order:paid:" + orderId
            }]]
          }
        } : {})
      })
    });
    const telegramResult = await telegramResponse.json();
    if (!telegramResponse.ok || !telegramResult.ok) {
      if (orderSaved) return send(res, 200, { ok: true, orderId: orderId, total: total, orderSaved: true, notificationSent: false });
      return send(res, 502, { error: "The store could not notify its order manager. Please contact support directly." });
    }
    return send(res, 200, { ok: true, orderId: orderId, total: total, orderSaved: orderSaved, notificationSent: true });
  } catch (_) {
    if (orderSaved) return send(res, 200, { ok: true, orderId: orderId, total: total, orderSaved: true, notificationSent: false });
    return send(res, 502, { error: "The order service is temporarily unavailable. Please contact support directly." });
  }
};
