const { send, configReady, currentUser, db } = require("../_wallet");
module.exports=async function handler(req,res) {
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
  if(req.method!=="POST") return send(res,405,{error:"Method not allowed."});
  if(!configReady()) return send(res,503,{error:"Referral service is not configured."});
  try {
    const user=await currentUser(req); if(!user) return send(res,401,{error:"Please sign in again."});
    let body=req.body; if(typeof body==="string"){try{body=JSON.parse(body)}catch(_){return send(res,400,{error:"Invalid referral code."})}}
    const code=String(body&&body.code||"").trim().toUpperCase();
    if(!/^BRZ[A-F0-9]{8}$/.test(code)) return send(res,400,{error:"That referral code format is invalid."});
    await db("rpc/attach_brizz_referral",{method:"POST",body:{p_user_id:user.id,p_referral_code:code}});
    return send(res,200,{ok:true});
  } catch(error) {
    const detail=String(error&&error.message||"");
    if(/Referral code not found|own referral|already attached/i.test(detail)) return send(res,409,{error:detail});
    console.error("BRIZZ referral attach failed:",detail);
    return send(res,502,{error:"Could not attach that referral code."});
  }
};
