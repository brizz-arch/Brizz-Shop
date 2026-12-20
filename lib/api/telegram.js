const crypto = require("crypto");
const catalog = require("../../catalog.json");
const { configReady, db } = require("./_wallet");
const { runClaimedUpdate, isRetryableError, telegramOrderId } = require("./_telegram-update-lifecycle");
const { isAdminPrivateChat, isOwnerTelegramUser } = require("./_telegram-auth");

function reply(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  return res.end(body);
}

async function telegram(method, payload) {
  const token = process.env.BOT_TOKEN;
  if (!token) {
    const error = new Error("Telegram bot token is not configured.");
    error.retryable = false;
    throw error;
  }

  let response;
  try {
    response = await fetch("https://api.telegram.org/bot" + token + "/" + method, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
  } catch (error) {
    error.retryable = true;
    throw error;
  }

  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) {
    const code = Number(result.error_code || response.status || 500);
    const error = new Error(result.description || "Telegram request failed.");
    error.status = code;
    error.retryable = code === 408 || code === 425 || code === 429 || code >= 500;
    error.retryAfter = result.parameters && result.parameters.retry_after || null;
    throw error;
  }
  return result.result;
}

function withCustomerNavigation(chatId, extra) {
  const options = Object.assign({}, extra || {});
  const markup = Object.assign({}, options.reply_markup || {});
  const rows = Array.isArray(markup.inline_keyboard) ? markup.inline_keyboard.slice() : [];
  const alreadyAdded = rows.some(function (row) {
    return Array.isArray(row) && row.some(function (button) { return button.callback_data === "backmenu"; });
  });
  if (!alreadyAdded) rows.push([{ text: "← Back to menu", callback_data: "backmenu" }]);
  markup.inline_keyboard = rows;
  options.reply_markup = markup;
  return options;
}

async function sendMessage(chatId, text, extra) {
  const options = Object.assign({
    chat_id: chatId,
    text: text,
    disable_web_page_preview: true
  }, extra || {});
  const skipBackMenu = options.skipBackMenu === true;
  const forceNewMessage = options.forceNewMessage === true;
  delete options.skipBackMenu;
  delete options.forceNewMessage;
  const finalOptions = skipBackMenu ? options : withCustomerNavigation(chatId, options);

  // Keep one editable interface message per private chat. Admin alerts can opt out.
  if (!forceNewMessage && configReady() && /^\d+$/.test(String(chatId))) {
    try {
      const session = await getSession(String(chatId));
      if (session.ui_message_id) {
        try {
          return await telegram("editMessageText", Object.assign({}, finalOptions, { message_id: session.ui_message_id }));
        } catch (editError) {
          if (/message is not modified/i.test(String(editError.message || ""))) return true;
          if (isRetryableError(editError)) throw editError;
          console.warn("BRIZZ Telegram screen edit failed; sending a replacement:", editError.message);
        }
      }
      const sent = await telegram("sendMessage", finalOptions);
      if (sent && sent.message_id) {
        await saveSession(String(chatId), Object.assign({}, session, { ui_message_id: sent.message_id }));
      }
      return sent;
    } catch (error) {
      if (isRetryableError(error)) throw error;
      console.error("BRIZZ Telegram single-message UI fallback:", error && error.message);
    }
  }
  return telegram("sendMessage", finalOptions);
}

async function sendPhoto(chatId, photo, caption) {
  return telegram("sendPhoto", withCustomerNavigation(chatId, {
    chat_id: chatId,
    photo: photo,
    caption: caption,
    disable_notification: false
  }));
}

async function answerCallback(callbackId, text, showAlert) {
  return telegram("answerCallbackQuery", {
    callback_query_id: callbackId,
    text: text || "Updated",
    show_alert: Boolean(showAlert)
  });
}

function isAdminChat(chatId, userId) {
  return isAdminPrivateChat(chatId, userId);
}

function adminUserId() {
  const value = String(process.env.ADMIN_USER_ID || "").trim();
  if (!value) return null;
  if (!/^[0-9a-f-]{36}$/i.test(value)) throw new Error("ADMIN_USER_ID must be a Supabase user UUID.");
  return value;
}

function orderKeyboard(orderId) {
  return { inline_keyboard: [[{ text: "✓ I verified the payment", callback_data: "order:paid:" + orderId }]] };
}

function topupKeyboard(transactionId) {
  return { inline_keyboard: [[
    { text: "✓ Approve & credit", callback_data: "topup:approve:" + transactionId },
    { text: "Reject", callback_data: "topup:reject:" + transactionId }
  ]] };
}

function money(value) {
  return "NPR " + Number(value || 0).toLocaleString("en-IN");
}

function escapeHtml(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, function (character) {
    return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character];
  });
}

function storeUrl() {
  return String(process.env.STORE_URL || "https://brizz-store.vercel.app").replace(/\/$/, "");
}

async function getSession(telegramUserId) {
  if (!configReady()) return {};
  const rows = await db(
    "telegram_bot_sessions?telegram_user_id=eq." + encodeURIComponent(String(telegramUserId)) + "&select=state"
  );
  return rows.length && rows[0].state && typeof rows[0].state === "object" ? rows[0].state : {};
}

async function saveSession(telegramUserId, state) {
  if (!configReady()) throw new Error("The BRIZZ order database is not configured.");
  const previous = await getSession(telegramUserId);
  const nextState = Object.assign({}, state || {});
  if (previous.ui_message_id) nextState.ui_message_id = previous.ui_message_id;
  await db("telegram_bot_sessions?on_conflict=telegram_user_id", {
    method: "POST",
    body: {
      telegram_user_id: String(telegramUserId),
      state: nextState,
      updated_at: new Date().toISOString()
    },
    prefer: "resolution=merge-duplicates,return=representation"
  });
}

async function clearSession(telegramUserId) {
  if (!configReady()) return;
  const previous = await getSession(telegramUserId);
  await db("telegram_bot_sessions?on_conflict=telegram_user_id", {
    method: "POST",
    body: {
      telegram_user_id: String(telegramUserId),
      state: previous.ui_message_id ? { ui_message_id: previous.ui_message_id } : {},
      updated_at: new Date().toISOString()
    },
    prefer: "resolution=merge-duplicates,return=representation"
  });
}

async function linkedAccount(telegramUserId) {
  if (!configReady()) return null;
  const rows = await db(
    "telegram_account_links?telegram_user_id=eq." + encodeURIComponent(String(telegramUserId)) +
    "&select=user_id,telegram_username"
  );
  return rows[0] || null;
}

async function mainMenu(chatId, firstName) {
  const welcomeName = escapeHtml(firstName || "there");
  await sendMessage(
    chatId,
    "✦ <b>WELCOME TO BRIZZ STORE</b> 🇳🇵\n<i>Your digital store, made simple.</i>\n\nHey <b>" + welcomeName + "</b>!\n\nDiscover our digital products, browse available plans, and place your orders directly through Telegram. You can also track your orders, check your wallet, and connect your website account whenever you need.\n\nChoose an option below to get started.",
    {
      skipBackMenu: true,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [
          [{ text: "🛍 Shop products", callback_data: "shop" }],
          [
            { text: "📦 My orders", callback_data: "myorders" },
            { text: "💳 My wallet", callback_data: "wallet" }
          ],
          [
            { text: "🔗 Link website account", callback_data: "link" },
            { text: "💬 Support", callback_data: "support_info" }
          ],
          [{ text: "↗ Open website", url: storeUrl() }]
        ]
      }
    }
  );
}

async function registerCommands() {
  try {
    await telegram("setMyCommands", {
      commands: [
        { command: "start", description: "Open the BRIZZ STORE menu" },
        { command: "shop", description: "Shop and place an order in Telegram" },
        { command: "catalog", description: "Browse products and prices" },
        { command: "myorders", description: "View your BRIZZ STORE orders" },
        { command: "wallet", description: "View your linked wallet balance" },
        { command: "link", description: "Connect your website account" },
        { command: "support", description: "Open or reply to a support ticket" },
        { command: "help", description: "Show bot help" },
        { command: "id", description: "Show your Telegram chat ID" },
        { command: "orders", description: "Admin: review pending orders" },
        { command: "topups", description: "Admin: review wallet top-ups" }
      ]
    });
  } catch (error) {
    console.error("BRIZZ command menu update failed:", error && error.message);
  }
}

async function showCatalog(chatId, telegramUserId, keepCart) {
  if (!configReady()) return sendMessage(chatId, "The BRIZZ order service is temporarily unavailable. Please try again later.");
  const existing = keepCart ? await getSession(telegramUserId) : {};
  const items = Array.isArray(existing.items) ? existing.items : [];
  await saveSession(telegramUserId, { step: "browse", items: items });
  const keyboard = catalog.products.map(function (product) {
    const variants = Array.isArray(product.variants) ? product.variants : [];
    if (!variants.length) {
      return [{ text: product.name + " · Ask for price", url: "https://t.me/BrizzXYeager" }];
    }
    const startingPrice = Math.min.apply(null, variants.map(function (variant) { return Number(variant.price); }));
    return [{ text: product.name + " · from " + money(startingPrice), callback_data: "p:" + product.id }];
  });
  await sendMessage(
    chatId,
    "🛍️ BRIZZ STORE CATALOG\nChoose a product below:",
    { reply_markup: { inline_keyboard: keyboard.concat([[{ text: "Cancel current order", callback_data: "cancel" }]]) } }
  );
}

async function showProduct(chatId, telegramUserId, productId) {
  const product = catalog.products.find(function (entry) { return entry.id === productId; });
  if (!product) return sendMessage(chatId, "That product is no longer available. Open /shop to browse again.");
  const variants = Array.isArray(product.variants) ? product.variants : [];
  if (!variants.length) return sendMessage(chatId, product.name + " is currently quote-only. Contact BRIZZ STORE support for availability and price.");
  const rows = variants.map(function (variant) {
    return [{ text: variant.label + " · " + money(variant.price), callback_data: "v:" + product.id + ":" + variant.id }];
  });
  await sendMessage(chatId, product.name + "\n\nChoose your duration:", { reply_markup: { inline_keyboard: rows } });
}

function cartText(items) {
  const lines = [];
  let total = 0;
  (items || []).forEach(function (item) {
    const product = catalog.products.find(function (entry) { return entry.id === item.productId; });
    const variant = product && (product.variants || []).find(function (entry) { return entry.id === item.variantId; });
    if (!product || !variant) return;
    const qty = Number(item.quantity || 1);
    const subtotal = variant.price * qty;
    total += subtotal;
    lines.push("• " + product.name + " — " + variant.label + " × " + qty + " = " + money(subtotal));
  });
  return { text: lines.join("\n"), total: total };
}

async function showCart(chatId, telegramUserId) {
  const session = await getSession(telegramUserId);
  const items = Array.isArray(session.items) ? session.items : [];
  if (!items.length) return showCatalog(chatId, telegramUserId, false);
  const summary = cartText(items);
  await saveSession(telegramUserId, { step: "cart_more", items: items });
  await sendMessage(
    chatId,
    "YOUR BRIZZ CART\n\n" + summary.text + "\n\nSubtotal: " + money(summary.total) + "\n\nAdd another product or continue to checkout.",
    {
      reply_markup: {
        inline_keyboard: [
          [{ text: "＋ Add another product", callback_data: "add" }],
          [{ text: "Continue to checkout →", callback_data: "checkout" }],
          [{ text: "Cancel order", callback_data: "cancel" }]
        ]
      }
    }
  );
}

async function chooseQuantity(chatId, telegramUserId, productId, variantId) {
  const product = catalog.products.find(function (entry) { return entry.id === productId; });
  const variant = product && (product.variants || []).find(function (entry) { return entry.id === variantId; });
  if (!product || !variant) return sendMessage(chatId, "That plan is unavailable. Please browse the catalogue again.");
  const previous = await getSession(telegramUserId);
  await saveSession(telegramUserId, {
    step: "quantity",
    productId: productId,
    variantId: variantId,
    items: Array.isArray(previous.items) ? previous.items : []
  });
  await sendMessage(
    product.name + " · " + variant.label + "\nPrice: " + money(variant.price) + "\n\nChoose quantity:",
    {
      reply_markup: {
        inline_keyboard: [[
          { text: "1", callback_data: "q:1" },
          { text: "2", callback_data: "q:2" },
          { text: "3", callback_data: "q:3" },
          { text: "5", callback_data: "q:5" }
        ], [{ text: "← Cancel selection", callback_data: "shop" }]]
      }
    }
  );
}

async function showPaymentOptions(chatId, telegramUserId) {
  const account = await linkedAccount(telegramUserId);
  const rows = [
    [{ text: "eSewa QR", callback_data: "pay:esewa" }],
    [{ text: "QR / Bank transfer", callback_data: "pay:bank" }]
  ];
  if (process.env.KHALTI_ID) rows.push([{ text: "Khalti", callback_data: "pay:khalti" }]);
  if (account) rows.push([{ text: "Use linked wallet balance", callback_data: "pay:wallet" }]);
  rows.push([{ text: "Ask admin for payment details", callback_data: "pay:support" }]);
  rows.push([{ text: "Cancel order", callback_data: "cancel" }]);
  await sendMessage(
    chatId,
    "Choose how you want to pay.\n\nManual payments stay pending until BRIZZ STORE verifies the money has arrived. Wallet payment is deducted immediately from your linked account.",
    { reply_markup: { inline_keyboard: rows } }
  );
}

async function showLinkInstructions(chatId, telegramUserId) {
  const account = await linkedAccount(telegramUserId);
  if (account) {
    return sendMessage(chatId, "Your Telegram is already connected to your BRIZZ STORE account. You can use your wallet here and view website orders with /myorders.");
  }
  await saveSession(telegramUserId, { step: "link_code" });
  await sendMessage(
    chatId,
    "CONNECT YOUR BRIZZ ACCOUNT\n\n1. Open the BRIZZ STORE website and sign in.\n2. Go to Dashboard → Profile → Connect Telegram.\n3. Generate the one-time code.\n4. Paste that code in this chat.\n\nThe code expires after 10 minutes. Your wallet will only be available after linking."
  );
}

async function handleLinkCode(chatId, telegramUser, code) {
  const normalized = String(code || "").trim().toUpperCase();
  if (!/^[A-F0-9]{8}$/.test(normalized)) {
    return sendMessage(chatId, "That code format is not valid. Paste the 8-character code from your BRIZZ dashboard, or send /cancel.");
  }
  const digest = crypto.createHash("sha256").update(normalized).digest("hex");
  try {
    const result = await db("rpc/claim_brizz_telegram_link", {
      method: "POST",
      body: {
        p_code_hash: digest,
        p_telegram_user_id: String(telegramUser.id),
        p_telegram_username: telegramUser.username || null
      }
    });
    await clearSession(telegramUser.id);
    await sendMessage(chatId, "✅ Your Telegram account is now linked to BRIZZ STORE.\n\nYou can use /wallet to check your balance and /myorders to view website and Telegram purchases.");
    return result;
  } catch (error) {
    if (isRetryableError(error)) throw error;
    return sendMessage(chatId, error.message || "That code could not be used. Generate a new one from your dashboard.");
  }
}

async function showWallet(chatId, telegramUserId) {
  const account = await linkedAccount(telegramUserId);
  if (!account) {
    return sendMessage(chatId, "Your wallet belongs to your BRIZZ website account. Link it first with /link, then you can use wallet balance for Telegram orders.");
  }
  const rows = await db("wallets?user_id=eq." + encodeURIComponent(account.user_id) + "&select=balance_npr");
  const balance = rows.length ? rows[0].balance_npr : 0;
  await sendMessage(chatId, "BRIZZ STORE WALLET\n\nAvailable balance: " + money(balance) + "\n\nTop-ups are still submitted on the website with a payment receipt and are credited after admin verification.", {
    reply_markup: { inline_keyboard: [[{ text: "Open wallet top-up page", url: storeUrl() + "/dashboard?view=wallet" }]] }
  });
}

function orderProgressText(order) {
  const status = String(order.status || "pending").toLowerCase();
  const progress = {
    pending: "Order received → • Payment review → Preparation → Delivery",
    payment_confirmed: "✓ Order received → ✓ Payment verified → • Preparation → Delivery",
    processing: "✓ Order received → ✓ Payment verified → ✓ Preparing → • Delivery",
    delivered: "✓ Order received → ✓ Payment verified → ✓ Prepared → ✓ Delivered",
    cancelled: "✕ Cancelled"
  };
  return progress[status] || "Current status: " + status.replace(/_/g, " ");
}

async function showMyOrders(chatId, telegramUserId) {
  if (!configReady()) return sendMessage(chatId, "Order history is temporarily unavailable.");
  try {
    const linked = await linkedAccount(telegramUserId);
    const resultSets = await Promise.all([
      db("store_orders?telegram_user_id=eq." + encodeURIComponent(String(telegramUserId)) + "&select=order_id,items,total_npr,status,payment_preference,delivered_content,delivered_at,created_at,updated_at&order=created_at.desc&limit=20"),
      linked
        ? db("store_orders?user_id=eq." + encodeURIComponent(linked.user_id) + "&select=order_id,items,total_npr,status,payment_preference,delivered_content,delivered_at,created_at,updated_at&order=created_at.desc&limit=20")
        : Promise.resolve([])
    ]);
    const map = new Map();
    resultSets.flat().forEach(function (order) { map.set(order.order_id, order); });
    const orders = Array.from(map.values()).sort(function (a, b) {
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    }).slice(0, 5);
    if (!orders.length) return sendMessage(chatId, "You have no BRIZZ STORE orders yet. Tap Shop products to place your first order.", {
      reply_markup: { inline_keyboard: [[{ text: "🛍 Shop products", callback_data: "shop" }]] }
    });
    const orderBlocks = orders.map(function (order) {
      const lines = (Array.isArray(order.items) ? order.items : []).map(function (item) {
        return "• " + item.product + " — " + item.plan + " × " + item.quantity;
      });
      const updated = order.delivered_at || order.updated_at || order.created_at;
      const delivery = String(order.delivered_content || "");
      const clippedDelivery = delivery.length > 450 ? delivery.slice(0, 450) + "\n…Open your website dashboard for the complete delivery." : delivery;
      return "Order: " + order.order_id + "\nStatus: " + String(order.status || "pending").replace(/_/g, " ").toUpperCase() +
        "\nProgress: " + orderProgressText(order) +
        "\nPayment: " + order.payment_preference + "\n" + lines.join("\n") + "\nTotal: " + money(order.total_npr) +
        "\nLast updated: " + new Date(updated).toLocaleString("en-NP") +
        (clippedDelivery ? "\n\nYour delivery:\n" + clippedDelivery : "");
    });
    await sendMessage(
      chatId,
      "YOUR BRIZZ STORE ORDERS\n\nShowing your latest " + orders.length + " order(s).\n\n" +
        orderBlocks.join("\n\n────────────\n\n"),
      { reply_markup: { inline_keyboard: [[{ text: "Open full order & delivery center", url: storeUrl() + "/dashboard?view=orders" }]] } }
    );
  } catch (error) {
    if (isRetryableError(error)) throw error;
    console.error("BRIZZ Telegram order history failed:", error && error.message);
    await sendMessage(chatId, "Could not load your orders right now. Please try again later.");
  }
}

async function showPendingOrders(chatId) {
  if (!configReady()) return sendMessage(chatId, "The order database is not configured yet.");
  const rows = await db(
    "store_orders?status=eq.pending&payment_preference=neq.Wallet&select=order_id,customer_name,customer_contact,total_npr,telegram_user_id&order=created_at.asc&limit=10"
  );
  if (!rows.length) return sendMessage(chatId, "No unpaid orders are waiting for review.");
  await sendMessage(chatId, "BRIZZ STORE — unpaid orders waiting for manual payment checks:", { forceNewMessage: true });
  for (const order of rows) {
    await sendMessage(
      chatId,
      "Order: " + order.order_id +
      "\nCustomer: " + order.customer_name +
      "\nContact: " + order.customer_contact +
      "\nTotal: " + money(order.total_npr) +
      "\n\nOnly tap after checking the payment in your receiving account.",
      { forceNewMessage: true, reply_markup: orderKeyboard(order.order_id) }
    );
  }
}

async function showPendingTopups(chatId) {
  if (!configReady()) return sendMessage(chatId, "The wallet database is not configured yet.");
  const rows = await db(
    "wallet_transactions?kind=eq.topup&status=eq.pending&select=id,amount_npr,reference&order=created_at.asc&limit=10"
  );
  if (!rows.length) return sendMessage(chatId, "No wallet top-ups are waiting for review.");
  await sendMessage(chatId, "BRIZZ STORE — pending wallet top-ups:", { forceNewMessage: true });
  for (const item of rows) {
    await sendMessage(
      chatId,
      "Reference: " + item.reference +
      "\nAmount: " + money(item.amount_npr) +
      "\n\nOpen the private Admin page to inspect the receipt before approving.",
      { forceNewMessage: true, reply_markup: topupKeyboard(item.id) }
    );
  }
}

async function handleAdminCallback(callback, chatId) {
  const parts = String(callback.data || "").split(":");
  const kind = parts[0];
  const action = parts[1];
  const id = parts.slice(2).join(":");
  try {
    if (!configReady()) throw new Error("The BRIZZ database is not configured.");
    if (kind === "order" && action === "paid" && /^BRZ-[A-Z0-9-]{5,40}$/.test(id)) {
      const found = await db(
        "store_orders?order_id=eq." + encodeURIComponent(id) +
        "&select=id,status,payment_preference,telegram_user_id"
      );
      if (!found.length) throw new Error("Order not found.");
      const order = found[0];
      if (order.payment_preference === "Wallet") throw new Error("Wallet orders are already paid by wallet checkout.");
      if (order.status !== "pending") throw new Error("This order has already been reviewed. Current status: " + order.status);
      const updated = await db(
        "store_orders?id=eq." + encodeURIComponent(order.id) + "&status=eq.pending",
        { method: "PATCH", body: { status: "payment_confirmed", updated_at: new Date().toISOString() } }
      );
      if (!updated.length) throw new Error("The order changed before this action completed. Refresh /orders.");
      await answerCallback(callback.id, "Payment marked as received.");
      await sendMessage(chatId, "Payment confirmed for " + id + ". You can now move it to Processing in the Admin dashboard.");
      if (order.telegram_user_id) {
        try {
          await sendMessage(order.telegram_user_id, "✅ Payment verified for BRIZZ STORE order " + id + ". The team will process your order next.", { forceNewMessage: true });
        } catch (_) {}
      }
      return;
    }
    if (kind === "topup" && ["approve", "reject"].includes(action) && /^[0-9a-f-]{36}$/i.test(id)) {
      if (action === "approve") {
        await db("rpc/approve_wallet_topup", {
          method: "POST",
          body: { p_transaction_id: id, p_admin_id: adminUserId() }
        });
        await answerCallback(callback.id, "Top-up approved. Wallet credited.");
        await sendMessage(chatId, "Top-up approved and wallet credited. Keep the payment receipt available for your records.");
      } else {
        const reviewedBy = adminUserId();
        const updated = await db(
          "wallet_transactions?id=eq." + encodeURIComponent(id) + "&kind=eq.topup&status=eq.pending",
          {
            method: "PATCH",
            body: {
              status: "rejected",
              reviewed_at: new Date().toISOString(),
              ...(reviewedBy ? { reviewed_by: reviewedBy } : {})
            }
          }
        );
        if (!updated.length) throw new Error("This top-up was already reviewed or no longer exists.");
        await answerCallback(callback.id, "Top-up rejected.");
        await sendMessage(chatId, "Top-up rejected. No wallet balance was added.");
      }
      return;
    }
    throw new Error("Unknown or invalid admin action.");
  } catch (error) {
    if (isRetryableError(error)) throw error;
    try { await answerCallback(callback.id, "Could not complete: " + (error.message || "request failed"), true); } catch (answerError) {
      if (isRetryableError(answerError)) throw answerError;
    }
    await sendMessage(chatId, "BRIZZ admin action failed: " + (error.message || "Unknown error"));
  }
}

async function createCustomerOrder(chatId, telegramUser, payment, updateId) {
  const telegramUserId = String(telegramUser.id);
  if (!configReady()) return sendMessage(chatId, "The BRIZZ order database is temporarily unavailable.");

  let checkoutKey = "";
  let orderId = "";
  try {
    // A retry of the same Telegram callback finds the order before reading the
    // cart, because a successful first attempt may already have cleared it.
    const byUpdate = await db(
      "store_orders?telegram_payment_update_id=eq." + encodeURIComponent(String(updateId)) +
      "&select=order_id,total_npr,status,payment_preference,telegram_checkout_key"
    );
    if (byUpdate.length) {
      const prior = byUpdate[0];
      if (prior.payment_preference !== "Wallet") {
        await saveSession(telegramUserId, { step: "receipt", orderId: prior.order_id });
      } else {
        await clearSession(telegramUserId);
      }
      await sendMessage(
        chatId,
        "✅ This checkout was already saved.\n\nReference: " + prior.order_id +
        "\nTotal: " + money(prior.total_npr) +
        "\nStatus: " + String(prior.status || "pending").replace(/_/g, " ") +
        "\n\nNo second payment or wallet deduction was created. Use /myorders to view it."
      );
      return;
    }

    const session = await getSession(telegramUserId);
    const items = Array.isArray(session.items) ? session.items : [];
    if (!items.length) return sendMessage(chatId, "Your cart is empty. Use /shop to choose a plan.");
    const name = String(session.name || "").trim();
    const contact = String(session.contact || "").trim();
    if (name.length < 2 || contact.length < 3) return sendMessage(chatId, "Your order details are incomplete. Use /shop to start again.");
    if (items.some(function (item) { return item.productId === "free-fire-topup"; }) && !String(session.note || "").trim()) {
      return sendMessage(chatId, "A Free Fire Player ID is required. Cancel and start the order again to add it.");
    }

    checkoutKey = /^[A-F0-9]{24}$/.test(String(session.checkoutKey || ""))
      ? String(session.checkoutKey)
      : crypto.randomBytes(12).toString("hex").toUpperCase();
    if (session.checkoutKey !== checkoutKey) {
      await saveSession(telegramUserId, Object.assign({}, session, { checkoutKey: checkoutKey }));
    }
    orderId = telegramOrderId(checkoutKey);

    // A second payment-button tap can have a different Telegram update ID but
    // the same checkout key. Both paths resolve to one unique order reference.
    const existing = await db(
      "store_orders?order_id=eq." + encodeURIComponent(orderId) +
      "&select=order_id,total_npr,status,payment_preference"
    );
    if (existing.length) {
      const prior = existing[0];
      if (prior.payment_preference !== "Wallet") {
        await saveSession(telegramUserId, { step: "receipt", orderId: prior.order_id });
      } else {
        await clearSession(telegramUserId);
      }
      await sendMessage(
        chatId,
        "✅ This checkout was already saved.\n\nReference: " + prior.order_id +
        "\nTotal: " + money(prior.total_npr) +
        "\nStatus: " + String(prior.status || "pending").replace(/_/g, " ") +
        "\n\nNo second payment or wallet deduction was created. Use /myorders to view it."
      );
      return;
    }

    const linked = await linkedAccount(telegramUserId);
    if (payment === "Wallet" && !linked) {
      return sendMessage(chatId, "Link your BRIZZ website account with /link before using wallet balance.");
    }

    let isReseller = false;
    if (linked) {
      const profileRows = await db(
        "customer_profiles?user_id=eq." + encodeURIComponent(linked.user_id) + "&select=reseller_status"
      );
      isReseller = Boolean(profileRows[0] && profileRows[0].reseller_status === "approved");
    }
    const discountPercent = isReseller
      ? Math.min(30, Math.max(1, Number(process.env.RESELLER_DISCOUNT_PERCENT || 10)))
      : 0;
    const pricedItems = [];
    let total = 0;
    for (const requested of items) {
      const product = catalog.products.find(function (entry) { return entry.id === requested.productId; });
      const variant = product && (product.variants || []).find(function (entry) { return entry.id === requested.variantId; });
      const quantity = Number(requested.quantity);
      if (!product || !variant || !Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
        throw new Error("One of the selected plans is no longer available. Please start again.");
      }
      const itemDiscount = isReseller && product.category !== "Game Top-Up" ? discountPercent : 0;
      const unitPrice = itemDiscount ? Math.max(1, Math.round(variant.price * (100 - itemDiscount) / 100)) : variant.price;
      total += unitPrice * quantity;
      pricedItems.push({
        product: product.name,
        plan: variant.label,
        price: unitPrice,
        regular_price: variant.price,
        discount_percent: itemDiscount,
        quantity: quantity
      });
    }

    let balanceAfter = null;
    if (payment === "Wallet") {
      const result = await db("rpc/checkout_brizz_telegram_wallet", {
        method: "POST",
        body: {
          p_user_id: linked.user_id,
          p_telegram_user_id: telegramUserId,
          p_telegram_username: telegramUser.username || null,
          p_order_id: orderId,
          p_checkout_key: checkoutKey,
          p_payment_update_id: updateId,
          p_customer_name: name,
          p_customer_contact: contact,
          p_note: String(session.note || ""),
          p_items: pricedItems,
          p_total_npr: total
        }
      });
      const saved = Array.isArray(result) ? result[0] : result;
      balanceAfter = saved && saved.balance_npr;
    } else {
      await db("store_orders", {
        method: "POST",
        body: {
          user_id: linked ? linked.user_id : null,
          telegram_user_id: telegramUserId,
          telegram_username: telegramUser.username || null,
          order_id: orderId,
          telegram_checkout_key: checkoutKey,
          telegram_payment_update_id: updateId,
          customer_name: name,
          customer_contact: contact,
          payment_preference: payment,
          note: String(session.note || "") || null,
          items: pricedItems,
          total_npr: total,
          status: "pending"
        }
      });
    }

    const itemLines = pricedItems.map(function (item) {
      return "• " + escapeHtml(item.product) + " — " + escapeHtml(item.plan) + " × " + item.quantity + " = " + money(item.price * item.quantity);
    });
    const adminLines = [
      "<b>NEW BRIZZ STORE TELEGRAM ORDER</b>",
      "<b>Reference:</b> " + escapeHtml(orderId),
      "<b>Customer:</b> " + escapeHtml(name),
      "<b>Telegram:</b> " + escapeHtml(telegramUser.username ? "@" + telegramUser.username : telegramUserId),
      "<b>Contact:</b> " + escapeHtml(contact),
      "<b>Payment:</b> " + escapeHtml(payment),
      "",
      "<b>Items</b>",
      itemLines.join("\n"),
      "",
      "<b>Total:</b> " + money(total),
      session.note ? "<b>Details:</b> " + escapeHtml(session.note) : "",
      payment === "Wallet" ? "<b>Wallet payment already deducted.</b>" : "<i>Verify the actual payment before confirming.</i>"
    ].filter(Boolean).join("\n");

    if (process.env.ADMIN_CHAT_ID) {
      try {
        await sendMessage(process.env.ADMIN_CHAT_ID, adminLines, { forceNewMessage: true,
          parse_mode: "HTML",
          reply_markup: payment === "Wallet" ? undefined : orderKeyboard(orderId)
        });
      } catch (error) {
        console.error("BRIZZ Telegram admin order alert failed:", error && error.message);
      }
    }

    await clearSession(telegramUserId);
    await sendMessage(
      chatId,
      "✅ ORDER SAVED — BRIZZ STORE\n\nReference: " + orderId + "\nTotal: " + money(total) +
      "\nPayment: " + payment + "\n\n" +
      (payment === "Wallet"
        ? "Your linked wallet was charged successfully. Remaining balance: " + money(balanceAfter) + "."
        : "Your order is saved as pending. Payment is checked manually; do not send money to an unverified account. Send your payment screenshot in this chat after paying.") +
      "\n\nYou can check progress anytime with /myorders."
    );

    if (payment === "eSewa") {
      try {
        await sendPhoto(chatId, storeUrl() + "/assets/payments/esewa-qr.png", "BRIZZ STORE eSewa payment QR\nOrder " + orderId + " · Pay " + money(total) + "\nSend your payment screenshot here after paying.");
      } catch (_) {
        await sendMessage(chatId, "Open the BRIZZ STORE support chat for the eSewa payment QR before paying.");
      }
    } else if (payment === "QR / Bank transfer") {
      try {
        await sendPhoto(chatId, storeUrl() + "/assets/payments/prime-bank-qr.png", "BRIZZ STORE bank QR\nOrder " + orderId + " · Pay " + money(total) + "\nSend your payment screenshot here after paying.");
      } catch (_) {
        await sendMessage(chatId, "Open the BRIZZ STORE support chat for the bank payment QR before paying.");
      }
    } else if (payment === "Khalti") {
      const details = [process.env.KHALTI_ID, process.env.KHALTI_NAME].filter(Boolean).join(" · ");
      await sendMessage(chatId, details ? "Khalti payment details: " + details + "\nPay " + money(total) + " and send your screenshot here." : "Please wait for BRIZZ STORE support to send the confirmed Khalti payment details.");
    } else if (payment === "Discuss with support") {
      await sendMessage(chatId, "BRIZZ STORE support will contact you with payment details. Please do not pay until you receive confirmed instructions.");
    }

    if (payment !== "Wallet") {
      await saveSession(telegramUserId, { step: "receipt", orderId: orderId });
    }
  } catch (error) {
    // If the database committed but the response was interrupted, locate the
    // existing order before deciding whether this update needs a retry.
    if (orderId) {
      try {
        const existing = await db(
          "store_orders?order_id=eq." + encodeURIComponent(orderId) +
          "&select=order_id,total_npr,status,payment_preference"
        );
        if (existing.length) {
          const prior = existing[0];
          if (prior.payment_preference !== "Wallet") {
            await saveSession(telegramUserId, { step: "receipt", orderId: prior.order_id });
          } else {
            await clearSession(telegramUserId);
          }
          await sendMessage(
            chatId,
            "✅ Your order is saved.\n\nReference: " + prior.order_id +
            "\nTotal: " + money(prior.total_npr) +
            "\nStatus: " + String(prior.status || "pending").replace(/_/g, " ") +
            "\n\nUse /myorders to check progress."
          );
          return;
        }
      } catch (lookupError) {
        if (isRetryableError(lookupError)) throw lookupError;
      }
    }
    if (isRetryableError(error)) throw error;
    console.error("BRIZZ Telegram checkout failed:", error && error.message);
    await sendMessage(chatId, "Your order could not be completed: " + (error.message || "Please try again. No order has been confirmed."));
  }
}

async function handleCustomerCallback(callback, chatId, updateId) {
  const user = callback.from || {};
  const telegramUserId = String(user.id || "");
  const data = String(callback.data || "");
  try {
    // Remove the keyboard from the message the customer just tapped so old
    // navigation buttons do not pile up under newer screens.
    if (callback.message && callback.message.message_id) {
      try {
        await telegram("editMessageReplyMarkup", {
          chat_id: chatId,
          message_id: callback.message.message_id,
          reply_markup: { inline_keyboard: [] }
        });
      } catch (keyboardError) {
        console.warn("BRIZZ Telegram keyboard cleanup skipped:", keyboardError && keyboardError.message);
      }
    }
    if (data === "shop") {
      await answerCallback(callback.id, "Opening shop");
      return showCatalog(chatId, telegramUserId, false);
    }
    if (data === "backmenu") {
      await answerCallback(callback.id, "Back to menu");
      await clearSession(telegramUserId);
      return mainMenu(chatId, user.first_name || "there");
    }
    if (data === "add") {
      await answerCallback(callback.id, "Choose another product");
      return showCatalog(chatId, telegramUserId, true);
    }
    if (data === "myorders") {
      await answerCallback(callback.id, "Loading your orders");
      return showMyOrders(chatId, telegramUserId);
    }
    if (data === "wallet") {
      await answerCallback(callback.id, "Loading your wallet");
      return showWallet(chatId, telegramUserId);
    }
    if (data === "support_info") {\n      await answerCallback(callback.id, "Support instructions");\n      return sendMessage(chatId, "BRIZZ STORE SUPPORT\\n\\nOpen a ticket: /support Describe your issue\\nView tickets: /support list", { forceNewMessage: true });\n    }\n    if (data === "link") {
      await answerCallback(callback.id, "Account linking");
      return showLinkInstructions(chatId, telegramUserId);
    }
    if (data === "cancel") {
      await clearSession(telegramUserId);
      await answerCallback(callback.id, "Order cancelled");
      return sendMessage(chatId, "Your current order was cancelled. Use /shop whenever you're ready.");
    }
    if (data.startsWith("p:")) {
      await answerCallback(callback.id, "Choose a duration");
      return showProduct(chatId, telegramUserId, data.slice(2));
    }
    if (data.startsWith("v:")) {
      const parts = data.split(":");
      await answerCallback(callback.id, "Choose quantity");
      return chooseQuantity(chatId, telegramUserId, parts[1], parts[2]);
    }
    if (data.startsWith("q:")) {
      const quantity = Number(data.slice(2));
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) throw new Error("Invalid quantity.");
      const session = await getSession(telegramUserId);
      if (session.step !== "quantity" || !session.productId || !session.variantId) throw new Error("Your selection expired. Please choose a product again.");
      const items = Array.isArray(session.items) ? session.items.slice() : [];
      if (items.length >= 12) throw new Error("Your cart can contain up to 12 plan selections.");
      items.push({ productId: session.productId, variantId: session.variantId, quantity: quantity });
      await saveSession(telegramUserId, { step: "cart_more", items: items });
      await answerCallback(callback.id, "Added to cart");
      return showCart(chatId, telegramUserId);
    }
    if (data === "checkout") {
      const session = await getSession(telegramUserId);
      if (!Array.isArray(session.items) || !session.items.length) throw new Error("Your cart is empty.");
      const checkoutKey = /^[A-F0-9]{24}$/.test(String(session.checkoutKey || ""))
        ? String(session.checkoutKey)
        : crypto.randomBytes(12).toString("hex").toUpperCase();
      await saveSession(telegramUserId, { step: "name", items: session.items, checkoutKey: checkoutKey });
      await answerCallback(callback.id, "Checkout started");
      return sendMessage(chatId, "CHECKOUT — STEP 1 OF 3\n\nWhat name should we put on your order?");
    }
    if (data.startsWith("pay:")) {
      const method = data.slice(4);
      const labels = { esewa: "eSewa", bank: "QR / Bank transfer", khalti: "Khalti", support: "Discuss with support", wallet: "Wallet" };
      const payment = labels[method];
      if (!payment) throw new Error("That payment method is unavailable.");
      await answerCallback(callback.id, "Creating your order");
      return createCustomerOrder(chatId, user, payment, updateId);
    }
    throw new Error("That button is no longer available. Open /shop and try again.");
  } catch (error) {
    if (isRetryableError(error)) throw error;
    try { await answerCallback(callback.id, error.message || "Could not complete that action.", true); } catch (answerError) {
      if (isRetryableError(answerError)) throw answerError;
    }
    await sendMessage(chatId, error.message || "Could not complete that action. Please try again.");
  }
}

async function handleCustomerText(message, chatId, telegramUser) {
  const telegramUserId = String(telegramUser.id);
  const text = String(message.text || "").trim();
  const session = await getSession(telegramUserId);

  if (session.step === "link_code") return handleLinkCode(chatId, telegramUser, text);
  if (session.step === "name") {
    if (text.length < 2 || text.length > 60) return sendMessage(chatId, "Please enter a name between 2 and 60 characters.");
    await saveSession(telegramUserId, Object.assign({}, session, { step: "contact", name: text }));
    return sendMessage(chatId, "CHECKOUT — STEP 2 OF 3\n\nEnter your WhatsApp or phone number so the team can reach you. Or send /skip to use your Telegram contact.");
  }
  if (session.step === "contact") {
    const fallback = telegramUser.username ? "Telegram @" + telegramUser.username : "Telegram ID " + telegramUserId;
    const contact = text.toLowerCase() === "/skip" ? fallback : text.slice(0, 80);
    if (contact.length < 3) return sendMessage(chatId, "Please enter a phone number or send /skip.");
    const hasFreeFire = (session.items || []).some(function (item) { return item.productId === "free-fire-topup"; });
    await saveSession(telegramUserId, Object.assign({}, session, {
      step: hasFreeFire ? "player_id" : "note",
      contact: contact
    }));
    return sendMessage(
      hasFreeFire
        ? "Enter the Free Fire Player ID for this top-up. Check it carefully before continuing."
        : "Add an order note if needed, or send /skip to continue."
    );
  }
  if (session.step === "player_id") {
    if (!/^[A-Za-z0-9_-]{4,30}$/.test(text)) return sendMessage(chatId, "Enter a valid Free Fire Player ID (4–30 letters or numbers).");
    await saveSession(telegramUserId, Object.assign({}, session, { step: "payment", note: "Free Fire Player ID: " + text }));
    return showPaymentOptions(chatId, telegramUserId);
  }
  if (session.step === "note") {
    const note = text.toLowerCase() === "/skip" ? "" : text.slice(0, 300);
    await saveSession(telegramUserId, Object.assign({}, session, { step: "payment", note: note }));
    return showPaymentOptions(chatId, telegramUserId);
  }
  if (session.step === "receipt") {
    if (text.toLowerCase() === "/done") {
      await clearSession(telegramUserId);
      return sendMessage(chatId, "Thanks. Your order is saved. Use /myorders to check its status.");
    }
    return sendMessage(chatId, "Send your payment screenshot as a photo in this chat, or send /done if you already sent it.");
  }
  return sendMessage(chatId, "Use /shop to browse and buy in Telegram, /myorders to track orders, or /link to connect your website account.");
}

async function handleMessagePhoto(message, chatId, updateId) {
  const telegramUser = message.from || {};
  const telegramUserId = String(telegramUser.id || "");
  const photos = Array.isArray(message.photo) ? message.photo : [];
  const photo = photos[photos.length - 1];
  if (!photo || !photo.file_id) return sendMessage(chatId, "I couldn't read that image. Please send the screenshot again as a photo.");
  if (!process.env.ADMIN_CHAT_ID) return sendMessage(chatId, "Your order is saved, but the store admin inbox is not configured. Contact support.");

  // First look up this exact update. If a previous attempt stored the receipt
  // but failed while notifying the admin, its retry can safely resume here.
  let orderRows = await db(
    "store_orders?telegram_receipt_update_id=eq." + encodeURIComponent(String(updateId)) +
    "&telegram_user_id=eq." + encodeURIComponent(telegramUserId) +
    "&select=id,order_id,telegram_receipt_file_id,telegram_receipt_update_id,telegram_receipt_notified_at"
  );
  let order = orderRows[0] || null;
  const session = await getSession(telegramUserId);

  if (!order) {
    if (session.step !== "receipt" || !session.orderId) {
      return sendMessage(chatId, "To send a payment screenshot, first place an order using /shop.");
    }
    orderRows = await db(
      "store_orders?order_id=eq." + encodeURIComponent(session.orderId) +
      "&telegram_user_id=eq." + encodeURIComponent(telegramUserId) +
      "&select=id,order_id,telegram_receipt_file_id,telegram_receipt_update_id,telegram_receipt_notified_at"
    );
    order = orderRows[0] || null;
    if (!order) return sendMessage(chatId, "I couldn't find the order linked to this receipt. Use /myorders or contact support.");

    if (order.telegram_receipt_update_id && String(order.telegram_receipt_update_id) !== String(updateId)) {
      return sendMessage(chatId, "BRIZZ STORE has already received a screenshot for this order. The team will review it; contact support if you need to replace it.");
    }

    if (!order.telegram_receipt_file_id) {
      const saved = await db(
        "store_orders?id=eq." + encodeURIComponent(order.id) + "&telegram_receipt_file_id=is.null",
        {
          method: "PATCH",
          body: {
            telegram_receipt_file_id: photo.file_id,
            telegram_receipt_update_id: updateId,
            telegram_receipt_submitted_at: new Date().toISOString()
          },
          prefer: "return=representation"
        }
      );
      if (saved.length) {
        order = saved[0];
      } else {
        const current = await db(
          "store_orders?id=eq." + encodeURIComponent(order.id) +
          "&select=id,order_id,telegram_receipt_file_id,telegram_receipt_update_id,telegram_receipt_notified_at"
        );
        order = current[0] || null;
        if (!order || String(order.telegram_receipt_update_id) !== String(updateId)) {
          return sendMessage(chatId, "A receipt was already attached to this order. Contact support if you need help.");
        }
      }
    }
  }

  if (!order || !order.telegram_receipt_file_id) {
    return sendMessage(chatId, "The payment screenshot could not be saved. Please send it again.");
  }

  if (!order.telegram_receipt_notified_at) {
    await sendPhoto(
      process.env.ADMIN_CHAT_ID,
      order.telegram_receipt_file_id,
      "BRIZZ STORE PAYMENT PROOF\nOrder: " + order.order_id +
      "\nCustomer: " + (telegramUser.username ? "@" + telegramUser.username : telegramUserId) +
      "\nTelegram ID: " + telegramUserId
    );
    await db(
      "store_orders?id=eq." + encodeURIComponent(order.id) +
      "&telegram_receipt_update_id=eq." + encodeURIComponent(String(order.telegram_receipt_update_id)),
      {
        method: "PATCH",
        body: { telegram_receipt_notified_at: new Date().toISOString() },
        prefer: "return=minimal"
      }
    );
  }

  await clearSession(telegramUserId);
  await sendMessage(chatId, "✅ Payment screenshot sent to BRIZZ STORE for manual review. Your order remains pending until the payment is verified. Use /myorders to track it.");
}


async function handleSupportCommand(message, chatId, telegramUser, updateId) {
  if (!configReady()) return sendMessage(chatId, "BRIZZ STORE support is temporarily unavailable. Please try again later.", { forceNewMessage: true });
  const raw = String(message && message.text || "");
  const argument = raw.replace(/^\\/support(?:@\\w+)?\\s*/i, "").trim();
  const telegramUserId = String(telegramUser.id);
  const linked = await linkedAccount(telegramUserId);

  if (!argument) {
    return sendMessage(
      chatId,
      "BRIZZ STORE SUPPORT\n\nOpen a ticket: /support Describe your issue\nView your tickets: /support list\nView or reply to a ticket: /support BRZ-REFERENCE Your reply\n\nThe same ticket reference works on the website and Telegram.",
      { forceNewMessage: true }
    );
  }

  if (argument.toLowerCase() === "list") {
    const tickets = await db(
      "support_tickets?telegram_user_id=eq." + encodeURIComponent(telegramUserId) +
      "&select=public_reference,subject,status,last_message_at&order=last_message_at.desc&limit=5"
    );
    if (!tickets.length) return sendMessage(chatId, "You have no Telegram support tickets yet. Open one with /support Describe your issue.", { forceNewMessage: true });
    const lines = tickets.map(ticket =>
      ticket.public_reference + " · " + String(ticket.status || "open").replace(/_/g, " ") +
      "\n" + String(ticket.subject || "Support request")
    );
    return sendMessage(chatId, "YOUR SUPPORT TICKETS\n\n" + lines.join("\n\n") +
      "\n\nOpen a conversation: /support BRZ-REFERENCE", { forceNewMessage: true });
  }

  const firstSpace = argument.search(/\s/);
  const firstToken = firstSpace < 0 ? argument : argument.slice(0, firstSpace);
  const replyReference = /^BRZ-/i.test(firstToken);
  if (replyReference) {
    const reference = firstToken.toUpperCase();
    if (!/^BRZ-[A-F0-9]{24}$/.test(reference)) {
      return sendMessage(chatId, "That support reference is invalid. Use /support list to see your tickets.", { forceNewMessage: true });
    }
    const replyText = firstSpace < 0 ? "" : argument.slice(firstSpace + 1).trim();
    if (!replyText) {
      const tickets = await db(
        "support_tickets?public_reference=eq." + encodeURIComponent(reference) +
        "&telegram_user_id=eq." + encodeURIComponent(telegramUserId) +
        "&select=id,public_reference,subject,status,category,order_id,last_message_at&limit=1"
      );
      const ticket = tickets[0];
      if (!ticket) return sendMessage(chatId, "I couldn't find that ticket under your Telegram account.", { forceNewMessage: true });
      const messages = await db(
        "support_messages?ticket_id=eq." + encodeURIComponent(ticket.id) +
        "&select=sender_type,body,created_at&order=created_at.asc&limit=100"
      );
      const transcript = messages.slice(-8).map(item => {
        const label = item.sender_type === "admin" ? "BRIZZ STORE" : "You";
        return label + ": " + String(item.body || "").slice(0, 420);
      });
      return sendMessage(
        chatId,
        "SUPPORT TICKET " + ticket.public_reference +
        "\nSubject: " + ticket.subject +
        "\nStatus: " + String(ticket.status).replace(/_/g, " ") +
        (ticket.order_id ? "\nOrder: " + ticket.order_id : "") +
        "\n\n" + transcript.join("\n\n") +
        (ticket.status === "closed" ? "\n\nThis ticket is closed." : "\n\nReply with: /support " + reference + " Your reply"),
        { forceNewMessage: true }
      );
    }

    const result = await db("rpc/add_brizz_support_message", {
      method: "POST",
      body: {
        p_public_reference: reference,
        p_sender_type: "customer",
        p_sender_user_id: linked && linked.user_id || null,
        p_sender_telegram_user_id: telegramUserId,
        p_message: replyText.slice(0, 3000),
        p_source_update_id: Number(updateId)
      }
    });
    const ticket = result && result.ticket || {};
    if (!result || !result.duplicate) await notifySupportAdmin(ticket, "A customer replied to a support ticket.", replyText, telegramUser);
    return sendMessage(chatId, "✅ Your reply was added to " + reference + ". The BRIZZ STORE team will respond in this same ticket.", { forceNewMessage: true });
  }

  const result = await db("rpc/create_brizz_support_ticket", {
    method: "POST",
    body: {
      p_user_id: linked && linked.user_id || null,
      p_telegram_user_id: telegramUserId,
      p_telegram_username: telegramUser.username || null,
      p_category: "other",
      p_subject: "Telegram support request",
      p_message: argument.slice(0, 3000),
      p_order_id: null,
      p_source_update_id: Number(updateId)
    }
  });
  const ticket = result && result.ticket || {};
  if (!result || !result.duplicate) await notifySupportAdmin(ticket, "A customer opened a new support ticket.", argument, telegramUser);
  return sendMessage(
    chatId,
    "✅ Your support ticket is open.\nReference: " + String(ticket.public_reference || "saved") +
      "\n\nView or reply in Telegram with:\n/support " + String(ticket.public_reference || "BRZ-REFERENCE"),
    { forceNewMessage: true }
  );
}
async function notifySupportAdmin(ticket, title, excerpt, telegramUser) {
  if (!process.env.ADMIN_CHAT_ID || !ticket || !ticket.public_reference) return;
  const customer = telegramUser && telegramUser.username ? "@" + telegramUser.username : String(telegramUser && telegramUser.id || "Telegram customer");
  const preview = String(excerpt || "").replace(/[\\u0000-\\u001f]+/g, " ").slice(0, 500);
  const text = [
    "BRIZZ STORE SUPPORT",
    title,
    "Ticket: " + ticket.public_reference,
    "Customer: " + customer,
    "Subject: " + String(ticket.subject || "Support request"),
    "",
    preview,
    "",
    "Open inbox: " + storeUrl() + "/admin?view=support&ticket=" + encodeURIComponent(ticket.public_reference)
  ].join("\\n");
  await telegram("sendMessage", {
    chat_id: process.env.ADMIN_CHAT_ID,
    text: text,
    disable_web_page_preview: true
  });
}

async function processTelegramUpdate(update, updateId) {
  const message = update.message;
  const callback = update.callback_query;
  const chat = (message && message.chat) || (callback && callback.message && callback.message.chat);
  const chatId = chat && chat.id;
  if (!chatId) return;

  // Orders and receipts contain private customer information. Keep all bot
  // commerce interactions in one-to-one chats, not groups or channels.
  if (chat.type && chat.type !== "private") return;

  const actor = (message && message.from) || (callback && callback.from) || {};
  if (actor.id) {
    await db("rpc/record_brizz_telegram_user", {
      method: "POST",
      body: {
        p_telegram_user_id: actor.id,
        p_username: actor.username || "",
        p_first_name: actor.first_name || "",
        p_last_name: actor.last_name || "",
        p_language_code: actor.language_code || "",
        p_update_id: updateId
      }
    });

    const accessRows = await db(
      "telegram_bot_users?telegram_user_id=eq." + encodeURIComponent(String(actor.id)) + "&select=is_banned,ban_reason"
    );
    if (!isOwnerTelegramUser(actor.id) && accessRows.length && accessRows[0].is_banned) {
      if (callback) await answerCallback(callback.id, "Your access to this bot has been restricted.", true);
      await sendMessage(chatId, "⛔ Your access to BRIZZ STORE bot has been restricted. If you believe this is a mistake, contact BRIZZ STORE support.");
      return;
    }
  }

  if (callback) {
    if (isAdminChat(chatId, actor.id) && /^(order|topup):/.test(String(callback.data || ""))) {
      await handleAdminCallback(callback, chatId);
    } else {
      await handleCustomerCallback(callback, chatId, updateId);
    }
    return;
  }

  const from = message && message.from || {};
  const telegramUserId = String(from.id || "");
  const rawText = String(message && message.text || "");
  const command = rawText.trim().split(/\s+/)[0].split("@")[0].toLowerCase();

  if (message && Array.isArray(message.photo) && message.photo.length) {
    await handleMessagePhoto(message, chatId, updateId);
    return;
  }

  if (command === "/start") {
    await registerCommands();
    await clearSession(telegramUserId);
    await mainMenu(chatId, from.first_name || "there");
  } else if (command === "/shop" || command === "/catalog") {
    await showCatalog(chatId, telegramUserId, false);
  } else if (command === "/myorders") {
    await showMyOrders(chatId, telegramUserId);
  } else if (command === "/wallet") {
    await showWallet(chatId, telegramUserId);
  } else if (command === "/link") {
    await showLinkInstructions(chatId, telegramUserId);
  } else if (command === "/cancel") {
    await clearSession(telegramUserId);
    await sendMessage(chatId, "Your current step was cancelled. Use /shop to start again.");
  } else if (command === "/support") {\n    await handleSupportCommand(message, chatId, from, updateId);\n  } else if (command === "/help") {\n    await sendMessage(chatId, "Use /shop to browse, /myorders to track orders, /support to open a support ticket, or /link to connect your website account.", { forceNewMessage: true });\n  } else if (command === "/id") {
    await sendMessage(chatId, "Your Telegram chat ID: " + chatId);
  } else if (command === "/orders" || command === "/pending") {
    if (!isAdminChat(chatId, from.id)) await sendMessage(chatId, "That command is available only to the BRIZZ STORE admin.");
    else await showPendingOrders(chatId);
  } else if (command === "/topups") {
    if (!isAdminChat(chatId, from.id)) await sendMessage(chatId, "That command is available only to the BRIZZ STORE admin.");
    else await showPendingTopups(chatId);
  } else {
    await handleCustomerText(message || {}, chatId, from);
  }
}

function matchesWebhookSecret(supplied, expected) {
  const left = Buffer.from(String(supplied || ""));
  const right = Buffer.from(String(expected || ""));
  return left.length > 0 && left.length === right.length && crypto.timingSafeEqual(left, right);
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return reply(res, 405, "Method not allowed");

  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!expectedSecret || !matchesWebhookSecret(req.headers && req.headers["x-telegram-bot-api-secret-token"], expectedSecret)) {
    return reply(res, 401, "Unauthorized");
  }

  let update = req.body || {};
  if (typeof update === "string") {
    try { update = JSON.parse(update); } catch (_) {
      return reply(res, 400, "Invalid Telegram update");
    }
  }
  const updateId = update && update.update_id;
  if (!Number.isSafeInteger(updateId) || updateId < 0 || !update || typeof update !== "object") {
    return reply(res, 400, "Invalid Telegram update");
  }
  if (!configReady()) {
    console.error("BRIZZ Telegram webhook cannot process updates because Supabase service configuration is missing.");
    return reply(res, 503, "Telegram update storage is temporarily unavailable");
  }

  try {
    const result = await runClaimedUpdate({
      updateId,
      claimUpdate: id => db("rpc/claim_brizz_telegram_update", {
        method: "POST",
        body: { p_update_id: id }
      }),
      processUpdate: async () => {
        try {
          await processTelegramUpdate(update, updateId);
        } catch (error) {
          if (error && error.retryable === false) {
            console.error("BRIZZ Telegram update rejected by a permanent service error:", error.message || error);
            const message = update.message;
            const callback = update.callback_query;
            const chat = (message && message.chat) || (callback && callback.message && callback.message.chat);
            if (chat && chat.id) {
              try {
                await sendMessage(chat.id, "BRIZZ STORE couldn't complete that request. Please check your details or contact support.");
              } catch (notificationError) {
                if (isRetryableError(notificationError)) throw notificationError;
              }
            }
            return;
          }
          throw error;
        }
      },
      completeUpdate: (id, token) => db("rpc/complete_brizz_telegram_update", {
        method: "POST",
        body: { p_update_id: id, p_lease_token: token }
      }),
      releaseUpdate: (id, token, message) => db("rpc/release_brizz_telegram_update", {
        method: "POST",
        body: { p_update_id: id, p_lease_token: token, p_error: message }
      })
    });
    return reply(res, 200, result.status === "duplicate" ? "Duplicate update acknowledged" : "OK");
  } catch (error) {
    console.error("BRIZZ Telegram webhook processing failed:", error && error.message, error && error.leaseReleaseFailed ? "(lease release also failed)" : "");
    return reply(res, 503, "Temporary update processing error");
  }
};

module.exports.orderProgressText = orderProgressText;
