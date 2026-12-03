const crypto = require("crypto");
const { send, configReady, currentUser, db } = require("../_wallet");

const REFERRAL_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 60 * 1000;

function signIntent(payload) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto.createHmac("sha256", process.env.SUPABASE_SERVICE_ROLE_KEY || "")
    .update(encoded).digest("base64url");
  return encoded + "." + signature;
}

function verifyIntent(token) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const expected = crypto.createHmac("sha256", process.env.SUPABASE_SERVICE_ROLE_KEY || "")
    .update(parts[0]).digest("base64url");
  const actualBuffer = Buffer.from(parts[1]);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(actualBuffer, expectedBuffer)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    if (payload.v !== 1 || !/^BRZ[A-F0-9]{8}$/.test(String(payload.code || "")) ||
        !Number.isFinite(payload.issuedAt) || payload.issuedAt > Date.now() + CLOCK_SKEW_MS) return null;
    return payload;
  } catch (_) { return null; }
}

module.exports = async function handler(req,res) {
  if (req.method === "GET") {
    if (!configReady()) return send(res,503,{error:"Referral leaderboard is unavailable."});
    try {
      const rows = await db("rpc/brizz_public_referral_leaderboard",{method:"POST",body:{}});
      const leaderboard = (Array.isArray(rows) ? rows : []).map((row,index) => ({
        rank:index+1,
        display_name:String(row.display_name || "BRIZZ Member").slice(0,60),
        referral_count:Number(row.referral_count || 0)
      }));
      const summary = Array.isArray(rows) && rows.length ? rows[0] : {};
      res.setHeader("Cache-Control","public, max-age=60, stale-while-revalidate=120");
      return send(res,200,{
        leaderboard,
        totalReferrers:Number(summary.total_referrers || 0),
        totalReferrals:Number(summary.total_referrals || 0)
      });
    } catch(error) {
      console.error("BRIZZ public referral leaderboard failed:",String(error && error.message || ""));
      return send(res,502,{error:"Referral leaderboard is temporarily unavailable."});
    }
  }
  if (req.method !== "POST") return send(res,405,{error:"Method not allowed."});
  if (!configReady()) return send(res,503,{error:"Referral service is not configured."});

  let body=req.body;
  if(typeof body==="string"){try{body=JSON.parse(body)}catch(_){return send(res,400,{error:"Invalid referral request."})}}

  if (body && body.action === "create-intent") {
    try {
      const code=String(body.code || "").trim().toUpperCase();
      if(!/^BRZ[A-F0-9]{8}$/.test(code)) return send(res,400,{error:"That referral code format is invalid."});
      const rows=await db("customer_profiles?referral_code=eq."+encodeURIComponent(code)+"&select=user_id&limit=1");
      if(!Array.isArray(rows) || !rows.length) return send(res,404,{error:"That referral link is not valid."});
      const intent=signIntent({v:1,code,issuedAt:Date.now()});
      res.setHeader("Cache-Control","no-store");
      return send(res,200,{intent});
    } catch(error) {
      console.error("BRIZZ referral intent creation failed:",String(error && error.message || ""));
      return send(res,502,{error:"Could not prepare this referral link. Please refresh and try again."});
    }
  }

  const user=await currentUser(req);
  if(!user) return send(res,401,{error:"Please sign in again."});
  const intent=verifyIntent(body && body.intent);
  if(!intent) return send(res,400,{error:"This referral link is invalid. Open the referrer's link again."});

  const createdAt=Date.parse(user.created_at || "");
  if(!Number.isFinite(createdAt) ||
     createdAt < intent.issuedAt - CLOCK_SKEW_MS ||
     createdAt > intent.issuedAt + REFERRAL_WINDOW_MS) {
    return send(res,403,{error:"Referrals are only counted for accounts created after opening the referral link. Existing accounts cannot add a referral later."});
  }

  try {
    await db("rpc/attach_brizz_referral",{method:"POST",body:{p_user_id:user.id,p_referral_code:intent.code}});
    return send(res,200,{ok:true});
  } catch(error) {
    const detail=String(error&&error.message||"");
    if(/Referral code not found|own referral|already attached/i.test(detail)) return send(res,409,{error:detail});
    console.error("BRIZZ referral attach failed:",detail);
    return send(res,502,{error:"Could not attach that referral."});
  }
};
