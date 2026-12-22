const { send, configReady, currentUser, isAdmin, db } = require("../_wallet");

function validDays(value) {
  if (value === "" || value === null || value === undefined) return null;
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error("Validity must be between 1 and 3650 days.");
  return days;
}
function expiryFrom(days, startsAt) {
  if (days === null) return null;
  const parsedStart = startsAt ? Date.parse(startsAt) : NaN;
  const base = Number.isFinite(parsedStart) && parsedStart > Date.now() ? parsedStart : Date.now();
  return new Date(base + days * 86400000).toISOString();
}
function parseDate(value, label) {
  if (!value) return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error("Invalid " + label + " date.");
  return new Date(parsed).toISOString();
}
function parseLimit(value) {
  if (value === "" || value === null || value === undefined) return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 1000000) throw new Error("Per-customer usage limit must be a positive whole number or unlimited.");
  return n;
}

module.exports = async function handler(req, res) {
  if (!["GET","POST","PATCH"].includes(req.method)) return send(res,405,{error:"Method not allowed."});
  if (!configReady()) return send(res,503,{error:"Coupon service is not configured."});
  try {
    const user=await currentUser(req);
    if(!user) return send(res,401,{error:"Please sign in again."});
    if(!isAdmin(user)) return send(res,403,{error:"Admin access required."});

    if(req.method==="GET"){
      // Persist expired coupons as paused when the admin opens the coupon manager.
      // Supabase Cron also runs this independently, so this does not depend on admin visits.
      await db(
        "store_coupons?is_active=eq.true&expires_at=lte."+encodeURIComponent(new Date().toISOString()),
        {method:"PATCH",body:{is_active:false},prefer:"return=minimal"}
      );
      const coupons=await db("store_coupons?select=id,code,discount_type,discount_value,min_order_npr,max_discount_npr,max_uses,used_count,starts_at,expires_at,validity_days,is_active,created_at&order=created_at.desc");
      return send(res,200,{coupons:coupons||[]});
    }

    let body=req.body;
    if(typeof body==="string"){try{body=JSON.parse(body);}catch(_){return send(res,400,{error:"Invalid coupon details."});}}
    if(!body || typeof body!=="object") return send(res,400,{error:"Invalid coupon details."});

    if(req.method==="PATCH"){
      const id=String(body.id||"");
      if(!/^[0-9a-f-]{36}$/i.test(id)) return send(res,400,{error:"Invalid coupon ID."});
      const patch={};
      if(typeof body.is_active==="boolean") patch.is_active=body.is_active;
      if(Object.prototype.hasOwnProperty.call(body,"max_uses")) patch.max_uses=parseLimit(body.max_uses);
      if(Object.prototype.hasOwnProperty.call(body,"duration_days")){
        const days=validDays(body.duration_days);
        const existing=await db("store_coupons?id=eq."+encodeURIComponent(id)+"&select=id,starts_at");
        if(!existing.length) return send(res,404,{error:"Coupon not found."});
        patch.validity_days=days;
        patch.expires_at=expiryFrom(days,existing[0].starts_at);
      }
      if(Object.prototype.hasOwnProperty.call(body,"starts_at")){
        patch.starts_at=parseDate(body.starts_at,"start");
        if(patch.validity_days===undefined && body.duration_days===undefined){
          const existing=await db("store_coupons?id=eq."+encodeURIComponent(id)+"&select=validity_days");
          if(existing[0] && existing[0].validity_days) patch.expires_at=expiryFrom(existing[0].validity_days,patch.starts_at);
        }
      }
      if(!Object.keys(patch).length) return send(res,400,{error:"No coupon changes were provided."});
      const rows=await db("store_coupons?id=eq."+encodeURIComponent(id),{method:"PATCH",body:patch});
      if(!rows||!rows.length)return send(res,404,{error:"Coupon not found."});
      return send(res,200,{ok:true,coupon:rows[0]});
    }

    const code=String(body.code||"").trim().toUpperCase();
    const type=String(body.discount_type||"percent");
    const value=Number(body.discount_value);
    const min=Number(body.min_order_npr||0);
    const maxUses=parseLimit(body.max_uses);
    const maxDiscount=body.max_discount_npr!==""&&body.max_discount_npr!=null?Number(body.max_discount_npr):null;
    const starts=parseDate(body.starts_at,"start");
    const days=validDays(body.duration_days);
    const expires=days!==null?expiryFrom(days,starts):parseDate(body.expires_at,"expiry");
    if(!/^[A-Z0-9_-]{3,32}$/.test(code)||!["percent","fixed"].includes(type)||!Number.isInteger(value)||value<1||(type==="percent"&&value>100)||!Number.isInteger(min)||min<0||(maxDiscount!==null&&(!Number.isInteger(maxDiscount)||maxDiscount<1))||(type==="fixed"&&maxDiscount!==null)||(starts&&expires&&Date.parse(expires)<=Date.parse(starts))) {
      return send(res,400,{error:"Check the coupon code, discount, minimum, per-customer usage limit and validity."});
    }
    const rows=await db("store_coupons",{method:"POST",body:{
      code,discount_type:type,discount_value:value,min_order_npr:min,
      max_uses:maxUses,max_discount_npr:maxDiscount,starts_at:starts,
      expires_at:expires,validity_days:days,is_active:true
    }});
    return send(res,201,{ok:true,coupon:rows&&rows[0]});
  }catch(error){
    const message=String(error&&error.message||"");
    if(/duplicate key|unique constraint/i.test(message))return send(res,409,{error:"That coupon code already exists."});
    if(/Validity|usage limit|Invalid .* date/i.test(message))return send(res,400,{error:message});
    console.error("BRIZZ admin coupons:",message);
    return send(res,500,{error:"Could not manage coupon codes."});
  }
};
