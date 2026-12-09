import { useContext, useEffect, useState } from "react";
import { AppCtx } from "../appContext.js";
import { DELIVERY_FEE, cartSummary } from "../lib/orders.js";
import { supabase } from "../supabaseClient";
import { t } from "../theme.js";

export const Cart=()=>{const {cart,mobileHeader,money,order,placeOrder,rmCart,s,setCart,setOrder,setTab,showError,updQty}=useContext(AppCtx);const[method,setMethod]=useState("pickup");const[addr,setAddr]=useState("");const[placing,setPlacing]=useState(false);const sum=cartSummary(cart,method);const canDel=cart.length>0&&cart.every(c=>c.seller.delivery);
    // Pause orders (Product P1): a kitchen can pause after its items went in the cart. Check every
    // kitchen in the cart when it opens and again at checkout; name paused kitchens and let the buyer
    // remove their items so the rest of the cart can still be ordered.
    const[pausedIds,setPausedIds]=useState([]);
    const sellerIdsKey=[...new Set(cart.map(c=>c.seller.id))].sort().join(",");
    const fetchPaused=async key=>{const ids=key?key.split(","):[];if(!ids.length)return[];const{data,error}=await supabase.from("profiles").select("id,orders_paused").in("id",ids);return error||!data?null:data.filter(r=>r.orders_paused).map(r=>r.id);};
    const refreshPaused=async()=>{const p=await fetchPaused(sellerIdsKey);if(p)setPausedIds(p);return p;};
    useEffect(()=>{let live=true;fetchPaused(sellerIdsKey).then(p=>{if(live&&p)setPausedIds(p);});return()=>{live=false;};},[sellerIdsKey]);
    const pausedKitchens=[...new Map(cart.filter(c=>pausedIds.includes(c.seller.id)).map(c=>[c.seller.id,c.seller])).values()];
    const pausedError=list=>{const names=list.map(k=>k.name);const who=names.length>1?names.slice(0,-1).join(", ")+" and "+names[names.length-1]:names[0];return`${who} ${names.length>1?"are":"is"} not currently accepting orders. Remove ${names.length>1?"their":"its"} items to order the rest.`;};
    const removeKitchen=id=>setCart(p=>p.filter(c=>c.seller.id!==id));
    if(order)return<>{mobileHeader}<div style={s.hdr}><span style={s.hdrT}>Confirmed!</span></div><div style={{...s.sec,maxWidth:500,margin:"0 auto",textAlign:"center",padding:"40px 20px"}}><div style={{fontSize:56,marginBottom:12}}>🎉</div><div style={{fontSize:18,fontWeight:700,marginBottom:6}}>Order Placed</div><button style={s.btn(true)} onClick={()=>{setOrder(null);setTab("browse");}}>Back to Browsing</button></div></>;
    return<>{mobileHeader}<div style={s.hdr}><span style={s.hdrT}>Your Order</span></div><div style={{maxWidth:600,margin:"0 auto"}}>
      {cart.length===0?<div style={{textAlign:"center",padding:"50px 20px",color:t.mut}}><div style={{fontSize:44,marginBottom:10}}>🛒</div><div style={{fontWeight:600}}>Nothing here yet</div></div>:<div style={s.sec}>
        {pausedKitchens.map(k=><div key={k.id} role="alert" style={{...s.tip,background:"#fef3c7",color:"#92400e",marginBottom:10,display:"flex",alignItems:"center",gap:10}}><span style={{flex:1}}><b>{k.name}</b> is not currently accepting orders.</span><button onClick={()=>removeKitchen(k.id)} aria-label={`Remove ${k.name} items`} style={{...s.btnS(false),flexShrink:0,minHeight:44}}>Remove</button></div>)}
        {cart.map(({seller:sl,item,qty})=><div key={item.id} style={{...s.card,padding:12,marginBottom:8}}><div style={{display:"flex",gap:10,alignItems:"center"}}><div style={{width:44,height:44,borderRadius:10,background:"#fef3c7",display:"flex",alignItems:"center",justifyContent:"center",fontSize:22,flexShrink:0,overflow:"hidden"}}>{item.image_url?<img src={item.image_url} alt="" style={{width:"100%",height:"100%",objectFit:"cover"}}/>:item.emoji}</div><div style={{flex:1}}><div style={{fontWeight:600,fontSize:13}}>{item.name}</div><div style={{fontSize:11,color:t.mut}}>{sl.name}{pausedIds.includes(sl.id)&&<span style={{color:"#92400e",fontWeight:600}}> · Not taking orders</span>}</div></div><div style={{display:"flex",alignItems:"center",gap:6}}><button onClick={()=>qty===1?rmCart(item.id):updQty(item.id,-1)} style={{...s.btnS(false),padding:"2px 8px",fontSize:14}}>{qty===1?"✕":"−"}</button><span style={{fontWeight:600,minWidth:16,textAlign:"center"}}>{qty}</span><button onClick={()=>updQty(item.id,1)} style={{...s.btnS(false),padding:"2px 8px",fontSize:14}}>+</button></div><span style={{fontWeight:700,color:t.pri,fontSize:14,minWidth:48,textAlign:"right"}}>{money(item.price*qty)}</span></div></div>)}
        <div style={{marginTop:14,fontWeight:600,fontSize:14,marginBottom:8}}>Fulfilment</div>
        <div style={{display:"flex",gap:8,marginBottom:12}}><button onClick={()=>setMethod("pickup")} style={{...s.btn(method==="pickup"),padding:"10px 0"}}>📦 Pickup</button>{canDel&&<button onClick={()=>setMethod("delivery")} style={{...s.btn(method==="delivery"),padding:"10px 0"}}>🚗 Delivery +{money(DELIVERY_FEE*sum.bakers.length)}</button>}</div>
        {method==="delivery"&&<input style={{...s.inp,marginBottom:12}} placeholder="Delivery address..." value={addr} onChange={e=>setAddr(e.target.value)}/>}
        {sum.splits&&<div style={{...s.tip,background:"#eff6ff",color:"#1e40af",marginBottom:12}}>This will be sent as {sum.bakers.length} separate orders, one to each baker.{method==="delivery"?` Delivery is ${money(DELIVERY_FEE)} per baker.`:""}</div>}
        <div style={{...s.card,padding:14}}>
          {sum.splits?sum.bakers.map(b=><div key={b.seller.id} style={{marginBottom:10,paddingBottom:8,borderBottom:`1px dashed ${t.bdr}`}}>
            <div style={{fontWeight:600,fontSize:13,marginBottom:4}}>{b.seller.name}</div>
            <div style={{display:"flex",justifyContent:"space-between",fontSize:13,marginBottom:4,color:t.mut}}><span>Items</span><span>{money(b.subtotal)}</span></div>
            {method==="delivery"&&<div style={{display:"flex",justifyContent:"space-between",fontSize:13,marginBottom:4,color:t.mut}}><span>Delivery</span><span>{money(b.fee)}</span></div>}
          </div>):<>
            <div style={{display:"flex",justifyContent:"space-between",fontSize:13,marginBottom:4}}><span>Subtotal</span><span>{money(sum.subtotal)}</span></div>
            {method==="delivery"&&<div style={{display:"flex",justifyContent:"space-between",fontSize:13,marginBottom:4}}><span>Delivery</span><span>{money(sum.fee)}</span></div>}
          </>}
          <div style={{display:"flex",justifyContent:"space-between",fontWeight:700,fontSize:16,paddingTop:8,borderTop:`1px solid ${t.bdr}`}}><span>Total</span><span style={{color:t.pri}}>{money(sum.total)}</span></div>
        </div>
        <button style={{...s.btn(true),marginTop:14,opacity:placing?0.6:1}} disabled={placing} onClick={async()=>{if(placing)return;if(method==="delivery"&&!addr.trim()){showError("Please enter a delivery address");return;}setPlacing(true);const p=await refreshPaused();const paused=cart.filter(c=>(p??pausedIds).includes(c.seller.id)).map(c=>c.seller);if(paused.length){setPlacing(false);showError(pausedError([...new Map(paused.map(k=>[k.id,k])).values()]));return;}const ok=await placeOrder(cart,method,addr);if(ok){setOrder({method,total:sum.total});setCart([]);}else{setPlacing(false);refreshPaused();}}}>{placing?"Placing order…":`Place Order · ${money(sum.total)}`}</button>
      </div>}</div></>;
  };
