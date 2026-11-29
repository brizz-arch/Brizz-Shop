const {send,configReady,currentUser,isAdmin,db}=require("../_wallet");
module.exports=async function handler(req,res){
 if(!["GET","POST"].includes(req.method)) return send(res,405,{error:"Method not allowed."});
 if(!configReady()) return send(res,503,{error:"Admin service is not configured."});
 try{
  const admin=await currentUser(req); if(!admin||!isAdmin(admin)) return send(res,403,{error:"Admin access required."});
  if(req.method==="GET"){
   const rows=await db("customer_profiles?reseller_status=eq.pending&select=user_id,display_name,referral_code,reseller_status,reseller_applied_at&order=reseller_applied_at.asc");
   return send(res,200,{applications:rows||[]});
  }
  let body=req.body;if(typeof body==="string"){try{body=JSON.parse(body)}catch(_){return send(res,400,{error:"Invalid review."})}}
  const id=String(body&&body.user_id||"");const approve=body&&body.approve===true;
  if(!/^[0-9a-f-]{36}$/i.test(id)) return send(res,400,{error:"Invalid customer."});
  const result=await db("rpc/review_brizz_reseller",{method:"POST",body:{p_user_id:id,p_approve:approve}});
  return send(res,200,{ok:true,result});
 }catch(error){console.error("BRIZZ reseller admin failed:",error&&error.message);return send(res,409,{error:"Could not review reseller application."});}
};
