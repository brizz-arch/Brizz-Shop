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

    if (url.pathname === "/api/products") {
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
      if (!env.DB) return json({ error: "database_unavailable" }, 503);

      try {
        const result = await env.DB.prepare(
          "SELECT id, slug, name, description, price_npr FROM products WHERE is_active = 1 ORDER BY name ASC LIMIT 100"
        ).all();
        return json({ products: result.results || [] });
      } catch {
        return json({ error: "database_unavailable" }, 503);
      }
    }

    if (url.pathname === "/api/telegram") {
      if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
      if (!env.TELEGRAM_WEBHOOK_SECRET || !env.DB) {
        return json({ error: "preview_not_configured" }, 503);
      }

      const supplied = request.headers.get("x-telegram-bot-api-secret-token") || "";
      const expected = env.TELEGRAM_WEBHOOK_SECRET;
      // Compare fixed-length digests to avoid an early-exit secret comparison.
      const encoder = new TextEncoder();
      const digest = async (value) => new Uint8Array(
        await crypto.subtle.digest("SHA-256", encoder.encode(value))
      );
      const [suppliedHash, expectedHash] = await Promise.all([
        digest(supplied),
        digest(expected)
      ]);
      let mismatch = 0;
      for (let i = 0; i < suppliedHash.length; i++) mismatch |= suppliedHash[i] ^ expectedHash[i];
      if (mismatch !== 0) return json({ error: "unauthorized" }, 401);

      const declaredLength = Number(request.headers.get("content-length") || 0);
      const maxBytes = 1024 * 1024;
      if (declaredLength > maxBytes) return json({ error: "payload_too_large" }, 413);

      let bytes;
      try {
        if (!request.body) return json({ error: "invalid_json" }, 400);
        const reader = request.body.getReader();
        const chunks = [];
        let total = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel();
            return json({ error: "payload_too_large" }, 413);
          }
          chunks.push(value);
        }
        bytes = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
      } catch {
        return json({ error: "invalid_body" }, 400);
      }

      let update;
      try {
        update = JSON.parse(new TextDecoder().decode(bytes));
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
