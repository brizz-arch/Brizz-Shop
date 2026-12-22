const { send, configReady, db } = require("../_wallet");
const catalog=require("../../../catalog.json");
module.exports=async function handler(req,res){
 if(req.method!=="POST")return send(res,405,{error:"Method not allowed."});
 if(!configReady())return send(res,503,{error:"Coupon service is not configured."});
 let body=req.body;if(typeof body==="string"){try{body=JSON.parse(body);}catch(_){return send(res,400,{error:"Invalid coupon request."});}}
 const code=String(body&&body.code||"").trim().toUpperCase();
 if(!/^[A-Z0-9_-]{3,32}$/.test(code))return send(res,400,{error:"Enter a valid coupon code."});
 let subtotal=0;
 if(!Array.isArray(body.items)||!body.items.length||body.items.length>12)return send(res,400,{error:"Your cart is empty."});
 for(const requested of body.items){
  const product=catalog.products.find(x=>x.id===String(requested.productId||""));
  const variant=product&&product.variants.find(x=>x.id===String(requested.variantId||""));
  const quantity=Number(requested.quantity);
  if(!product||!variant||!Number.isInteger(quantity)||quantity<1||quantity>10)return send(res,400,{error:"A cart item is invalid. Refresh your cart."});
  subtotal+=variant.price*quantity;
 }
 try{
  const rows=await db("store_coupons?code=eq."+encodeURIComponent(code)+"&select=code,discount_type,discount_value,min_order_npr,max_discount_npr,max_uses,used_count,starts_at,expires_at,is_active");
  const c=rows&&rows[0];
  if(!c)return send(res,400,{error:"Coupon code is invalid or inactive."});
  const now=Date.now();
  if(c.expires_at&&now>=Date.parse(c.expires_at)){
   if(c.is_active)await db("store_coupons?code=eq."+encodeURIComponent(code)+"&is_active=eq.true",{method:"PATCH",body:{is_active:false},prefer:"return=minimal"});
   return send(res,400,{error:"This coupon has expired and has been paused."});
  }
  if(!c.is_active)return send(res,400,{error:"Coupon code is invalid or inactive."});
  if(c.starts_at&&now<Date.parse(c.starts_at))return send(res,400,{error:"This coupon is not active yet."});
  if(subtotal<Number(c.min_order_npr||0))return send(res,400,{error:"Your order does not meet the minimum spend for this coupon."});
  let discount=c.discount_type==="percent"?Math.floor(subtotal*Number(c.discount_value)/100):Number(c.discount_value);
  if(c.max_discount_npr)discount=Math.min(discount,Number(c.max_discount_npr));
  discount=Math.min(discount,Math.max(0,subtotal-1));
  if(discount<=0)return send(res,400,{error:"This coupon cannot be applied to this cart."});
  return send(res,200,{ok:true,code:c.code,subtotal_npr:subtotal,discount_npr:discount,total_npr:subtotal-discount});
 }catch(error){console.error("BRIZZ coupon validation:",error.message);return send(res,502,{error:"Could not verify this coupon right now."});}
};