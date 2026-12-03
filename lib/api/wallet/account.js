const { send, configReady, currentUser, db } = require("../_wallet");
module.exports = async function handler(req,res) {
  if (!["GET","PATCH"].includes(req.method)) return send(res,405,{error:"Method not allowed."});
  if (!configReady()) return send(res,503,{error:"Account service is not configured."});
  try {
    const user=await currentUser(req);
    if(!user) return send(res,401,{error:"Please sign in again."});
    if(req.method==="PATCH") {
      let body=req.body; if(typeof body==="string"){try{body=JSON.parse(body)}catch(_){return send(res,400,{error:"Invalid profile."})}}
      const displayName=String(body&&body.display_name||"").trim().slice(0,60);
      if(displayName.length<2) return send(res,400,{error:"Name must contain at least 2 characters."});
      const rows=await db("customer_profiles?user_id=eq."+encodeURIComponent(user.id),{method:"PATCH",body:{display_name:displayName,updated_at:new Date().toISOString()}});
      if(!rows.length) return send(res,404,{error:"Profile not found. Please sign out and sign in again."});
    }
    let rows=await db("customer_profiles?user_id=eq."+encodeURIComponent(user.id)+"&select=user_id,display_name,referral_code,referred_by,reseller_status,reseller_applied_at");
    if(!rows.length) {
      const code=await db("rpc/make_brizz_referral_code",{method:"POST",body:{}});
      const referralCode=typeof code==="string"?code:code;
      rows=await db("customer_profiles",{method:"POST",body:{user_id:user.id,display_name:String(user.user_metadata&& (user.user_metadata.full_name||user.user_metadata.name)||""),referral_code:referralCode}});
    }
    const profile=rows[0];
    const leaderboard=await db("rpc/brizz_leaderboard",{method:"POST",body:{}});
    const referralStatsRows=await db("rpc/brizz_referral_summary",{method:"POST",body:{p_user_id:user.id}});
    const referralStats=Array.isArray(referralStatsRows) ? (referralStatsRows[0] || {}) : {};
    const referralCount=Number(referralStats.referral_count || 0);
    const referredUsers=Array.isArray(referralStats.referred_members) ? referralStats.referred_members : [];
    return send(res,200,{
      profile,
      leaderboard:leaderboard||[],
      referralCount,
      referredUsers,
      discountPercent:profile.reseller_status==="approved"?Math.min(30,Math.max(1,Number(process.env.RESELLER_DISCOUNT_PERCENT||10))):0
    });
  } catch(error) {
    console.error("BRIZZ account load failed:",error&&error.message);
    return send(res,502,{error:"Could not load your account."});
  }
};
