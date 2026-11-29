const { send, configReady, currentUser, db } = require("../_wallet");
module.exports=async function handler(req,res) {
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
