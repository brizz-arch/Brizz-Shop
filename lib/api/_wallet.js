const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const ANON_KEY = process.env.SUPABASE_ANON_KEY || "";

function send(res, status, data) {
  // Node ServerResponse.setHeader() returns undefined, so do not chain .send() after it.
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  return res.end(JSON.stringify(data));
}
function configReady() {
  return Boolean(SUPABASE_URL && SERVICE_KEY && ANON_KEY);
}
function bearer(req) {
  const value = String(req.headers.authorization || "");
  return value.startsWith("Bearer ") ? value.slice(7) : "";
}
async function currentUser(req) {
  const token = bearer(req);
  if (!token || !configReady()) return null;
  const response = await fetch(SUPABASE_URL + "/auth/v1/user", {
    headers: { apikey: ANON_KEY, Authorization: "Bearer " + token }
  });
  if (!response.ok) return null;
  return response.json();
}
async function db(path, options = {}) {
  let response;
  try {
    response = await fetch(SUPABASE_URL + "/rest/v1/" + path, {
      method: options.method || "GET",
      headers: {
        apikey: SERVICE_KEY,
        Authorization: "Bearer " + SERVICE_KEY,
        "Content-Type": "application/json",
        Prefer: options.prefer || "return=representation"
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body)
    });
  } catch (error) {
    error.retryable = true;
    throw error;
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data && (data.message || data.details) ? (data.message || data.details) : "Wallet database request failed");
    error.status = response.status;
    error.retryable = response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500;
    throw error;
  }
  return data;
}
async function signedProofUrl(path) {
  const encoded = String(path).split("/").map(encodeURIComponent).join("/");
  const response = await fetch(SUPABASE_URL + "/storage/v1/object/sign/wallet-proofs/" + encoded, {
    method: "POST",
    headers: {
      apikey: SERVICE_KEY,
      Authorization: "Bearer " + SERVICE_KEY,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ expiresIn: 3600 })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.signedURL) return null;
  return data.signedURL.startsWith("http") ? data.signedURL : SUPABASE_URL + "/storage/v1" + data.signedURL;
}
function isAdmin(user) {
  const allowed = (process.env.ADMIN_EMAILS || "").split(",").map(x => x.trim().toLowerCase()).filter(Boolean);
  return Boolean(user && user.email && allowed.includes(user.email.toLowerCase()));
}
module.exports = { send, configReady, currentUser, db, isAdmin, bearer, signedProofUrl, SUPABASE_URL };
