const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
});

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
      return json({
        ok: true,
        service: "brizz-store-preview-worker",
        database: Boolean(env.DB),
        telegramSecretConfigured: Boolean(env.TELEGRAM_WEBHOOK_SECRET)
      });
    }

    if (url.pathname === "/api/telegram") {
      if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
      if (!env.TELEGRAM_WEBHOOK_SECRET || !env.DB) {
        return json({ error: "preview_not_configured" }, 503);
      }

      const supplied = request.headers.get("x-telegram-bot-api-secret-token") || "";
      if (supplied !== env.TELEGRAM_WEBHOOK_SECRET) {
        return json({ error: "unauthorized" }, 401);
      }

      const length = Number(request.headers.get("content-length") || 0);
      if (length > 1024 * 1024) return json({ error: "payload_too_large" }, 413);

      let update;
      try {
        update = await request.json();
      } catch {
        return json({ error: "invalid_json" }, 400);
      }

      if (!update || !Number.isSafeInteger(update.update_id) || update.update_id < 0) {
        return json({ error: "invalid_update" }, 400);
      }

      // Preview-only ingestion: record update IDs once, but do not send replies,
      // change orders, touch wallets, or deliver keys in this scaffold.
      try {
        const result = await env.DB.prepare(
          "INSERT OR IGNORE INTO telegram_updates (update_id, received_at) VALUES (?, ?)"
        ).bind(update.update_id, new Date().toISOString()).run();

        return json({
          ok: true,
          accepted: true,
          duplicate: result.meta?.changes === 0
        });
      } catch {
        return json({ error: "database_unavailable" }, 503);
      }
    }

    return json({ error: "not_found" }, 404);
  }
};
