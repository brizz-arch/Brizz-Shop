const { send, configReady, currentUser, isAdmin, db } = require("../_wallet");
module.exports = async function handler(req, res) {
  if (!["GET","POST","PATCH"].includes(req.method)) return send(res,405,{error:"Method not allowed."});
  if (!configReady()) return send(res,503,{error:"Coupon service is not configured."});
  try {
    const user=await currentUser(req);
    if(!user) return send(res,401,{error:"Please sign in again."});
    if(!isAdmin(user)) return send(res,403,{error:"Admin access required."});
    if(req.method==="GET"){
      const coupons=await db("store_coupons?select=id,code,discount_type,discount_value,min_order_npr,max_discount_npr,max_uses,used_count,starts_at,expires_at,is_active,created_at&order=created_at.desc");
      return send(res,200,{coupons:coupons||[]});
    }
    let body=req.body;
    if(typeof body==="string"){try{body=JSON.parse(body);}catch(_){return send(res,400,{error:"Invalid coupon details."});}}
    if(req.method==="PATCH"){
      const id=String(body&&body.id||"");
      if(!/^[0-9a-f-]{36}$/i.test(id)||typeof body.is_active!=="boolean") return send(res,400,{error:"Invalid coupon update."});
      const rows=await db("store_coupons?id=eq."+encodeURIComponent(id),{method:"PATCH",body:{is_active:body.is_active}});
      if(!rows||!rows.length)return send(res,404,{error:"Coupon not found."});
      return send(res,200,{ok:true,coupon:rows[0]});
    }
    const code=String(body&&body.code||"").trim().toUpperCase();
    const type=String(body&&body.discount_type||"percent");
    const value=Number(body&&body.discount_value);
    const min=Number(body&&body.min_order_npr||0);
    const maxUses=body&&body.max_uses!==""&&body.max_uses!=null?Number(body.max_uses):null;
    const maxDiscount=body&&body.max_discount_npr!==""&&body.max_discount_npr!=null?Number(body.max_discount_npr):null;
    const starts=body&&body.starts_at?new Date(body.starts_at).toISOString():null;
    const expires=body&&body.expires_at?new Date(body.expires_at).toISOString():null;
    if(!/^[A-Z0-9_-]{3,32}$/.test(code)||!["percent","fixed"].includes(type)||!Number.isInteger(value)||value<1||(type==="percent"&&value>100)||(type==="fixed"&&!Number.isInteger(value))||!Number.isInteger(min)||min<0||(maxUses!==null&&(!Number.isInteger(maxUses)||maxUses<1))||(maxDiscount!==null&&(!Number.isInteger(maxDiscount)||maxDiscount<1))||(type==="fixed"&&maxDiscount!==null)||(starts&&Number.isNaN(Date.parse(starts)))||(expires&&Number.isNaN(Date.parse(expires)))||(starts&&expires&&Date.parse(expires)<=Date.parse(starts))) return send(res,400,{error:"Check the coupon code, discount, minimum, usage limit and dates."});
    const rows=await db("store_coupons",{method:"POST",body:{code,discount_type:type,discount_value:value,min_order_npr:min,max_uses:maxUses,max_discount_npr:maxDiscount,starts_at:starts,expires_at:expires,is_active:true}});
    return send(res,201,{ok:true,coupon:rows&&rows[0]});
  }catch(error){
    const message=String(error&&error.message||"");
    if(/duplicate key|unique constraint/i.test(message))return send(res,409,{error:"That coupon code already exists."});
    console.error("BRIZZ admin coupons:",message);
    return send(res,500,{error:"Could not manage coupon codes."});
  }
};