const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function getIdempotencyKey(req) {
  const headers = req && req.headers || {};
  const raw = headers["idempotency-key"] || headers["Idempotency-Key"] || "";
  const key = String(Array.isArray(raw) ? raw[0] : raw).trim().toLowerCase();
  return UUID_PATTERN.test(key) ? key : "";
}

function webOrderId(key) {
  const normalized = String(key || "").trim().toLowerCase();
  if (!UUID_PATTERN.test(normalized)) throw new Error("A valid checkout idempotency key is required.");
  return "BRZ-WEB-" + normalized.replace(/-/g, "").slice(0, 24).toUpperCase();
}

module.exports = { UUID_PATTERN, getIdempotencyKey, webOrderId };
