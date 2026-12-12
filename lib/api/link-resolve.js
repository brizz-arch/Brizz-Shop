"use strict";

module.exports = async function handler(req, res) {
  const send = (status, payload) => {
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    return res.end(JSON.stringify(payload));
  };

  if (req.method !== "POST") return send(405, { error: "Method not allowed." });
  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch (_) { return send(400, { error: "Invalid link request." }); }
  }
  const raw = String(body && body.url || "").trim();
  if (!raw || raw.length > 2048) return send(400, { error: "Paste a valid VPLINKS URL." });

  let current;
  try { current = new URL(raw); } catch (_) { return send(400, { error: "That URL is not valid." }); }
  if (current.protocol !== "https:" || !["vplink.in", "www.vplink.in"].includes(current.hostname) || current.username || current.password || current.port) {
    return send(400, { error: "Only https://vplink.in links are supported." });
  }

  try {
    for (let hop = 0; hop < 6; hop++) {
      const response = await fetch(current.toString(), {
        method: "GET",
        redirect: "manual",
        headers: { "User-Agent": "BRIZZ-STORE-Link-Resolver/1.0", "Accept": "text/html,application/xhtml+xml,*/*;q=0.8" },
        signal: AbortSignal.timeout(7000)
      });
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        const next = new URL(location, current);
        if (!["http:", "https:"].includes(next.protocol) || next.username || next.password) {
          return send(422, { error: "The short link returned an unsupported destination." });
        }
        if (["vplink.in", "www.vplink.in"].includes(next.hostname) && next.protocol === "https:" && !next.port) {
          current = next;
          continue;
        }
        return send(200, {
          ok: true,
          resolved: true,
          destination: next.toString(),
          message: "A standard redirect was found. No ad page or countdown was skipped."
        });
      }
      return send(200, {
        ok: true,
        resolved: false,
        status: response.status,
        message: "This link did not return a standard HTTP redirect. It may use a webpage, JavaScript, an ad step, a timer or verification that this tool does not bypass."
      });
    }
    return send(200, { ok: true, resolved: false, message: "Too many redirect steps. Open the original link and complete any required steps there." });
  } catch (error) {
    console.error("BRIZZ link resolver:", error && error.message);
    return send(502, { error: "Could not check that link right now. Try again later." });
  }
};
