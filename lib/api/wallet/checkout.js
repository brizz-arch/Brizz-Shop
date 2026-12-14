const catalog = require("../../../catalog.json");
const { send, configReady, currentUser, db } = require("../_wallet");
const { getIdempotencyKey, webOrderId } = require("../_checkout-idempotency");

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });
  if (!configReady()) return send(res, 503, { error: "Wallet checkout is not configured." });
  try {
    const user = await currentUser(req);
    if (!user) return send(res, 401, { error: "Sign in to your BRIZZ STORE wallet before paying." });
    const idempotencyKey = getIdempotencyKey(req);
    if (!idempotencyKey) return send(res, 400, { error: "Checkout session expired. Please submit your order again." });
    const orderId = webOrderId(idempotencyKey);

    async function existingWalletOrder() {
      const rows = await db(
        "store_orders?checkout_idempotency_key=eq." + encodeURIComponent(idempotencyKey) +
        "&select=user_id,order_id,total_npr,status,payment_preference"
      );
      if (!rows.length) return null;
      const existing = rows[0];
      if (String(existing.user_id || "") !== String(user.id) || existing.payment_preference !== "Wallet") {
        const error = new Error("This checkout reference belongs to another account or payment method.");
        error.status = 409;
        throw error;
      }
      const wallets = await db("wallets?user_id=eq." + encodeURIComponent(user.id) + "&select=balance_npr");
      return {
        orderId: existing.order_id,
        total: Number(existing.total_npr || 0),
        balance: Number(wallets[0] && wallets[0].balance_npr || 0),
        status: existing.status
      };
    }

    async function replyWithExistingWalletOrder(existing) {
      return send(res, 200, {
        ok: true,
        orderId: existing.orderId,
        total: existing.total,
        balance: existing.balance,
        notificationSent: false,
        idempotentReplay: true,
        status: existing.status
      });
    }

    async function finalizeExistingCouponReservation() {
      const redemptions = await db(
        "store_coupon_redemptions?order_id=eq." + encodeURIComponent(orderId) +
        "&select=code,subtotal_npr,discount_npr"
      );
      if (!redemptions.length) return;
      await db("rpc/confirm_brizz_coupon", { method: "POST", body: { p_order_id: orderId } });
      const redemption = redemptions[0];
      await db(
        "store_orders?checkout_idempotency_key=eq." + encodeURIComponent(idempotencyKey),
        {
          method: "PATCH",
          body: {
            subtotal_npr: redemption.subtotal_npr,
            discount_npr: redemption.discount_npr,
            coupon_code: redemption.code
          }
        }
      );
    }

    const priorOrder = await existingWalletOrder();
    if (priorOrder) {
      try { await finalizeExistingCouponReservation(); }
      catch (error) { console.error("BRIZZ existing wallet coupon finalization:", error && error.message); }
      return replyWithExistingWalletOrder(priorOrder);
    }
    let body = req.body;
    if (typeof body === "string") {
      try { body = JSON.parse(body); } catch (_) { return send(res, 400, { error: "Invalid checkout details." }); }
    }
    const name = String(body && body.name || "").trim().slice(0, 60);
    const contact = String(body && body.contact || "").trim().slice(0, 80);
    const note = String(body && body.note || "").trim().slice(0, 300);
    if (name.length < 2 || contact.length < 3) return send(res, 400, { error: "Enter your name and contact details." });
    if (!Array.isArray(body.items) || !body.items.length || body.items.length > 12) return send(res, 400, { error: "Your cart is empty or invalid." });
    const containsFreeFire = body.items.some((item) => String(item && item.productId || "") === "free-fire-topup");
    if (containsFreeFire && note.length < 5) return send(res, 400, { error: "Enter your Free Fire Player ID in the order note." });

    const profileRows = await db("customer_profiles?user_id=eq."+encodeURIComponent(user.id)+"&select=reseller_status");
    const isReseller = Boolean(profileRows[0] && profileRows[0].reseller_status === "approved");
    const discountPercent = isReseller ? Math.min(30, Math.max(1, Number(process.env.RESELLER_DISCOUNT_PERCENT || 10))) : 0;
    const items = [];
    let total = 0;
    for (const requested of body.items) {
      const product = catalog.products.find((entry) => entry.id === String(requested.productId || ""));
      const variant = product && product.variants.find((entry) => entry.id === String(requested.variantId || ""));
      const quantity = Number(requested.quantity);
      if (!product || !variant || !Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
        return send(res, 400, { error: "A selected plan is invalid. Refresh your cart and try again." });
      }
      const itemDiscountPercent = isReseller && product.category !== "Game Top-Up" ? discountPercent : 0;
      const unitPrice = itemDiscountPercent ? Math.max(1, Math.round(variant.price * (100 - itemDiscountPercent) / 100)) : variant.price;
      total += unitPrice * quantity;
      items.push({ product: product.name, plan: variant.label, price: unitPrice, regular_price: variant.price, discount_percent: itemDiscountPercent, quantity });
    }

    let discount = 0;
    let couponCode = "";
    if(body.couponCode){
      try {
        const claimed=await db("rpc/claim_brizz_coupon",{method:"POST",body:{p_code:String(body.couponCode).trim().toUpperCase(),p_user_id:user.id,p_order_id:orderId,p_subtotal_npr:total,p_customer_key:"user:"+user.id}});
        const claim=Array.isArray(claimed)?claimed[0]:claimed;
        discount=Number(claim.discount_npr||0);total=Number(claim.total_npr||total);couponCode=String(claim.code||"");
      } catch(couponError) {
        try {
          const existing = await existingWalletOrder();
          if (existing) return await replyWithExistingWalletOrder(existing);
        } catch (lookupError) {
          if (lookupError.status === 409) return send(res, 409, { error: lookupError.message });
        }
        return send(res,400,{error:couponError.message||"This coupon cannot be applied."});
      }
    }
    if (total >= 1100 && body.highValueConfirmed !== true) {
      if (couponCode) {
        await db("rpc/release_brizz_coupon",{method:"POST",body:{p_order_id:orderId}}).catch(()=>{});
      }
      return send(res, 428, {
        confirmationRequired: true,
        total_npr: total,
        message: "Please confirm this wallet purchase twice before payment."
      });
    }

    let result;
    try { result = await db("rpc/checkout_with_wallet", {
      method: "POST",
      body: {
        p_user_id: user.id,
        p_order_id: orderId,
        p_customer_name: name,
        p_customer_contact: contact,
        p_note: note,
        p_items: items,
        p_total_npr: total,
        p_checkout_idempotency_key: idempotencyKey
      }
    }); } catch(error) {
      try {
        const existing = await existingWalletOrder();
        if (existing) {
          try { await finalizeExistingCouponReservation(); }
          catch (finalizeError) { console.error("BRIZZ recovered wallet coupon finalization:", finalizeError && finalizeError.message); }
          return await replyWithExistingWalletOrder(existing);
        }
      } catch (lookupError) {
        if (lookupError.status === 409) return send(res, 409, { error: lookupError.message });
        if (lookupError.retryable) throw lookupError;
      }
      if(couponCode) await db("rpc/release_brizz_coupon",{method:"POST",body:{p_order_id:orderId}}).catch(()=>{});
      throw error;
    }
    const saved = Array.isArray(result) ? result[0] : result;
    if (saved && saved.already_processed) {
      try { await finalizeExistingCouponReservation(); }
      catch (finalizeError) { console.error("BRIZZ duplicate wallet coupon finalization:", finalizeError && finalizeError.message); }
      const wallets = await db("wallets?user_id=eq." + encodeURIComponent(user.id) + "&select=balance_npr");
      return send(res, 200, {
        ok:true, orderId:orderId, total:total,
        balance:Number(wallets[0] && wallets[0].balance_npr || 0),
        notificationSent:false, idempotentReplay:true
      });
    }
    if(couponCode){
      try { await db("rpc/confirm_brizz_coupon",{method:"POST",body:{p_order_id:orderId}}); }
      catch(confirmError) { console.error("BRIZZ coupon confirmation:",confirmError.message); }

      try { await db("store_orders?id=eq."+encodeURIComponent(saved.order_uuid),{method:"PATCH",body:{subtotal_npr:total+discount,discount_npr:discount,coupon_code:couponCode}}); } catch(updateError) { console.error("BRIZZ coupon order metadata update:",updateError.message); }
    }

    const token = process.env.BOT_TOKEN;
    const adminChatId = process.env.ADMIN_CHAT_ID;
    let notificationSent = false;
    if (token && adminChatId) {
      const lines = items.map((item) => "• " + item.product + " — " + item.plan + " × " + item.quantity);
      const message = [
        "<b>BRIZZ STORE — WALLET ORDER PAID</b>",
        "<b>Reference:</b> " + orderId,
        "<b>Customer:</b> " + String(user.email || user.id).replace(/[&<>"]/g, ""),
        "<b>Contact:</b> " + name.replace(/[&<>"]/g, "") + " · " + contact.replace(/[&<>"]/g, ""),
        "<b>Items:</b>",
        ...lines,
        (items.some((item) => item.discount_percent > 0) ? "<b>Reseller discount:</b> applies to eligible products only (not game top-ups).\\n" : "") +
        (couponCode ? "<b>Coupon:</b> " + couponCode + "\\n<b>Discount:</b> NPR " + discount.toLocaleString("en-IN") + "\\n" : "") + "<b>Total:</b> NPR " + total.toLocaleString("en-IN"),
        "<b>Remaining balance:</b> NPR " + Number(saved.balance_npr).toLocaleString("en-IN"),
        note ? "<b>Order note / Player details:</b> " + note.replace(/[&<>"]/g, "") : ""
      ].join("\n");
      try {
        const sent = await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: adminChatId, text: message, parse_mode: "HTML", disable_web_page_preview: true })
        });
        const data = await sent.json();
        notificationSent = Boolean(sent.ok && data.ok);
      } catch (_) { /* Order and wallet debit are already committed atomically. */ }
    }

    return send(res, 201, {
      ok: true,
      orderId: orderId,
      total: total,
      balance: saved.balance_npr,
      notificationSent
    });
  } catch (error) {
    const detail = String(error && error.message || "");
    if (error && error.status === 409) {
      return send(res, 409, { error: detail || "This checkout reference is already in use." });
    }
    if (/Insufficient wallet balance/i.test(detail)) {
      return send(res, 409, { error: "Your wallet balance is too low for this order. Please top up first." });
    }
    console.error("BRIZZ wallet checkout failed:", detail);
    return send(res, 502, { error: "Wallet checkout could not be completed. Your balance has not been charged unless the order was successfully created." });
  }
};
