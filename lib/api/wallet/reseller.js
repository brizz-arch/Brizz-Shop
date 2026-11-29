const { send, configReady, currentUser, db } = require("../_wallet");
module.exports=async function handler(req,res) {
  if(req.method!=="POST") return send(res,405,{error:"Method not allowed."});
  if(!configReady()) return send(res,503,{error:"Reseller service is not configured."});
  try {
    const user=await currentUser(req); if(!user) return send(res,401,{error:"Please sign in again."});
    const result=await db("rpc/apply_brizz_reseller",{method:"POST",body:{p_user_id:user.id}});
    return send(res,201,{ok:true,result:Array.isArray(result)?result[0]:result});
  } catch(error) {
    const detail=String(error&&error.message||"");
    if(/at least NPR 1,000|already a reseller|already pending/i.test(detail)) return send(res,409,{error:detail});
    console.error("BRIZZ reseller application failed:",detail);
    return send(res,502,{error:"Could not submit reseller application."});
  }
};
