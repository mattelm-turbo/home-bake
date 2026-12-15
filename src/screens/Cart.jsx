import { useContext, useEffect, useState } from "react";
import { AppCtx } from "../appContext.js";
import { cartSummary } from "../lib/orders.js";
import { inRange, outOfRangeMessage } from "../lib/delivery.js";
import { supabase } from "../supabaseClient";
import { NOTES_MAX, WINDOW_LABEL, fmtDate, fulfilLine, shopTimingLine, validDates, windowsFor } from "../lib/timing.js";
import { t } from "../theme.js";

export const Cart=()=>{const {cart,changeLocation,chosenSuburb,mobileHeader,money,order,placeOrder,rmCart,s,setCart,setOrder,setTab,showError,updQty}=useContext(AppCtx);const[method,setMethod]=useState("pickup");const[addr,setAddr]=useState("");const[placing,setPlacing]=useState(false);
    // Pause orders (Product P1): a kitchen can pause after its items went in the cart. Check every
    // kitchen in the cart when it opens and again at checkout; name paused kitchens and let the buyer
    // remove their items so the rest of the cart can still be ordered.
    const[pausedIds,setPausedIds]=useState([]);
    const sellerIdsKey=[...new Set(cart.map(c=>c.seller.id))].sort().join(",");
    // Order timing: the kitchens' current notice and baking days are read with the paused flag,
    // so a change made after the shop page loaded still applies here.
    const[liveK,setLiveK]=useState({});
    const fetchPaused=async key=>{const ids=key?key.split(","):[];if(!ids.length)return{paused:[],live:{}};const{data,error}=await supabase.from("profiles").select("id,orders_paused,notice_days,bake_days,state,delivery,delivery_fee,delivery_radius_km,delivery_fees,daily_limit,lat,lng").in("id",ids);if(error||!data)return null;
      // Delivery spec: dates on which a kitchen has reached its daily limit are not offered.
      const full=await supabase.rpc("kitchen_full_dates",{kitchens:ids});
      return{paused:data.filter(r=>r.orders_paused).map(r=>r.id),live:Object.fromEntries(data.map(r=>[r.id,r])),full:full.error?null:(full.data||{})};};
    const[fullDates,setFullDates]=useState({});
    const apply=r=>{setPausedIds(r.paused);setLiveK(r.live);if(r.full)setFullDates(r.full);};
    const refreshPaused=async()=>{const r=await fetchPaused(sellerIdsKey);if(r)apply(r);return r?.paused??null;};
    useEffect(()=>{let live=true;fetchPaused(sellerIdsKey).then(r=>{if(live&&r)apply(r);});return()=>{live=false;};},[sellerIdsKey]);
    // { [sellerId]: { date, window, notes } }
    const[when,setWhen]=useState({});
    const[moreDates,setMoreDates]=useState({});
    const setW=(id,patch)=>setWhen(p=>({...p,[id]:{...p[id],...patch}}));
    const kitchenOf=sl=>({...sl,...(liveK[sl.id]||{})});
    const sum=cartSummary(cart.map(c=>({...c,seller:kitchenOf(c.seller)})),method,chosenSuburb);
    const canDel=cart.length>0&&cart.every(c=>kitchenOf(c.seller).delivery);
    // Kitchens in the cart that don't deliver to the buyer's suburb (radius, delivery spec).
    const outKitchens=method==="delivery"?sum.bakers.map(b=>b.seller).filter(k=>!pausedIds.includes(k.id)&&!inRange(k,chosenSuburb)):[];
    // A choice counts only while it is still valid (settings or the clock can move on).
    const choiceFor=sl=>{const k=kitchenOf(sl);const w=when[sl.id]||{};const full=fullDates[sl.id]||[];const dates=validDates(k).filter(d=>!full.includes(d));const date=dates.includes(w.date)?w.date:null;const win=date&&windowsFor(k,date).some(x=>x.key===w.window)?w.window:null;return{k,dates,date,window:win,notes:(w.notes||"").slice(0,NOTES_MAX)};};
    const pausedKitchens=[...new Map(cart.filter(c=>pausedIds.includes(c.seller.id)).map(c=>[c.seller.id,c.seller])).values()];
    const pausedError=list=>{const names=list.map(k=>k.name);const who=names.length>1?names.slice(0,-1).join(", ")+" and "+names[names.length-1]:names[0];return`${who} ${names.length>1?"are":"is"} not currently accepting orders. Remove ${names.length>1?"their":"its"} items to order the rest.`;};
    const removeKitchen=id=>setCart(p=>p.filter(c=>c.seller.id!==id));
    if(order)return<>{mobileHeader}<div style={s.hdr}><span style={s.hdrT}>Confirmed!</span></div><div style={{...s.sec,maxWidth:500,margin:"0 auto",textAlign:"center",padding:"40px 20px"}}><div style={{fontSize:56,marginBottom:12}}>🎉</div><div style={{fontSize:18,fontWeight:700,marginBottom:12}}>Order Placed</div>{(order.kitchens||[]).map(k=><div key={k.id} style={{...s.card,padding:14,marginBottom:10,textAlign:"left"}}><div style={{fontWeight:700,fontSize:14}}>{k.name}</div><div style={{fontSize:14,marginTop:4}}>{fulfilLine({method:order.method,fulfil_date:k.date,fulfil_window:k.window})}</div>{k.notes&&<div style={{fontSize:13,color:t.mut,marginTop:6,whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>Notes: {k.notes}</div>}</div>)}<div style={{height:6}}/><button style={s.btn(true)} onClick={()=>{setOrder(null);setTab("browse");}}>Back to Browsing</button></div></>;
    return<>{mobileHeader}<div style={s.hdr}><span style={s.hdrT}>Your Order</span></div><div style={{maxWidth:600,margin:"0 auto"}}>
      {cart.length===0?<div style={{textAlign:"center",padding:"50px 20px",color:t.mut}}><div style={{fontSize:44,marginBottom:10}}>🛒</div><div style={{fontWeight:600}}>Nothing here yet</div></div>:<div style={s.sec}>
        {pausedKitchens.map(k=><div key={k.id} role="alert" style={{...s.tip,background:"#fef3c7",color:"#92400e",marginBottom:10,display:"flex",alignItems:"center",gap:10}}><span style={{flex:1}}><b>{k.name}</b> is not currently accepting orders.</span><button onClick={()=>removeKitchen(k.id)} aria-label={`Remove ${k.name} items`} style={{...s.btnS(false),flexShrink:0,minHeight:44}}>Remove</button></div>)}
        {cart.map(({seller:sl,item,qty})=><div key={item.id} style={{...s.card,padding:12,marginBottom:8}}><div style={{display:"flex",gap:10,alignItems:"center"}}><div style={{width:44,height:44,borderRadius:10,background:"#fef3c7",display:"flex",alignItems:"center",justifyContent:"center",fontSize:22,flexShrink:0,overflow:"hidden"}}>{item.image_url?<img src={item.image_url} alt="" style={{width:"100%",height:"100%",objectFit:"cover"}}/>:item.emoji}</div><div style={{flex:1}}><div style={{fontWeight:600,fontSize:13}}>{item.name}</div><div style={{fontSize:11,color:t.mut}}>{sl.name}{pausedIds.includes(sl.id)&&<span style={{color:"#92400e",fontWeight:600}}> · Not taking orders</span>}</div></div><div style={{display:"flex",alignItems:"center",gap:6}}><button onClick={()=>qty===1?rmCart(item.id):updQty(item.id,-1)} style={{...s.btnS(false),padding:"2px 8px",fontSize:14}}>{qty===1?"✕":"−"}</button><span style={{fontWeight:600,minWidth:16,textAlign:"center"}}>{qty}</span><button onClick={()=>updQty(item.id,1)} style={{...s.btnS(false),padding:"2px 8px",fontSize:14}}>+</button></div><span style={{fontWeight:700,color:t.pri,fontSize:14,minWidth:48,textAlign:"right"}}>{money(item.price*qty)}</span></div></div>)}
        <div style={{marginTop:14,fontWeight:600,fontSize:14,marginBottom:8}}>Fulfilment</div>
        <div style={{display:"flex",gap:8,marginBottom:12}}><button onClick={()=>setMethod("pickup")} style={{...s.btn(method==="pickup"),padding:"10px 0",minHeight:44}}>📦 Pickup</button>{canDel&&<button onClick={()=>setMethod("delivery")} style={{...s.btn(method==="delivery"),padding:"10px 0",minHeight:44}}>🚗 Delivery {(()=>{const f=cartSummary(cart.map(c=>({...c,seller:kitchenOf(c.seller)})),"delivery",chosenSuburb).fee;return f>0?`+${money(f)}`:"· Free";})()}</button>}</div>
        {method==="delivery"&&<><input style={{...s.inp,marginBottom:6}} placeholder="Delivery address..." aria-describedby="deliver-area" value={addr} onChange={e=>setAddr(e.target.value)}/>
        {/* Product P2: the radius is checked against this area, so say which one it is. */}
        <div id="deliver-area" style={{fontSize:13,color:t.mut,marginBottom:12,display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}><span>{!chosenSuburb?"No delivery area chosen.":chosenSuburb.name&&chosenSuburb.name!=="Current location"?`Delivering to the ${chosenSuburb.name} area.`:"Delivering near your current location."}</span><button type="button" onClick={changeLocation} style={{background:"none",border:"none",padding:"0 4px",minHeight:44,color:"#9a3412",fontWeight:600,fontSize:13,textDecoration:"underline",cursor:"pointer"}}>Change</button></div></>}
        {outKitchens.map(k=><div key={k.id} role="alert" style={{...s.tip,background:"#fef3c7",color:"#92400e",marginBottom:10,display:"flex",alignItems:"center",gap:10}}><span style={{flex:1}}>{outOfRangeMessage(k,chosenSuburb)}</span><button onClick={()=>removeKitchen(k.id)} aria-label={`Remove ${k.name} items`} style={{...s.btnS(false),flexShrink:0,minHeight:44}}>Remove</button></div>)}
        {sum.bakers.map(b=>{const sl=b.seller;if(pausedIds.includes(sl.id))return null;const c=choiceFor(sl);const id=sl.id;const showAll=moreDates[id];const shown=showAll?c.dates:c.dates.slice(0,6);const chip=on=>({minHeight:44,padding:"0 12px",borderRadius:22,fontSize:13,fontWeight:600,cursor:"pointer",border:`1.5px solid ${on?t.pri:t.bdr}`,background:on?t.pri:t.card,color:on?"#fff":t.txt,whiteSpace:"nowrap"});
          return<section key={id} aria-labelledby={`when-${id}`} style={{...s.card,padding:14,marginBottom:12}}>
            <div id={`when-${id}`} style={{fontWeight:700,fontSize:14}}>When? · {sl.name}</div>
            <div style={{fontSize:12,color:t.mut,margin:"2px 0 10px"}}>{shopTimingLine(c.k)}</div>
            {c.dates.length===0?<div role="status" style={{...s.tip,background:"#fef3c7",color:"#92400e"}}>{sl.name} has no dates available in the next 3 weeks.</div>:<>
            <div id={`when-${id}-date`} style={{fontSize:13,fontWeight:600,marginBottom:6}}>Date</div>
            <div role="radiogroup" aria-labelledby={`when-${id}-date`} style={{display:"flex",flexWrap:"wrap",gap:6,marginBottom:6}}>{shown.map(d=><button key={d} type="button" role="radio" aria-checked={c.date===d} onClick={()=>setW(id,{date:d})} style={chip(c.date===d)}>{fmtDate(d)}</button>)}</div>
            {c.dates.length>6&&<button type="button" onClick={()=>setMoreDates(p=>({...p,[id]:!showAll}))} style={{background:"none",border:"none",color:"#9a3412",fontWeight:600,fontSize:13,cursor:"pointer",minHeight:44,padding:0,marginBottom:4}}>{showAll?"Fewer dates":"More dates"}</button>}
            <div id={`when-${id}-win`} style={{fontSize:13,fontWeight:600,margin:"6px 0"}}>Time</div>
            <div role="radiogroup" aria-labelledby={`when-${id}-win`} style={{display:"flex",flexWrap:"wrap",gap:6,marginBottom:12}}>{(c.date?windowsFor(c.k,c.date):Object.keys(WINDOW_LABEL).map(key=>({key,label:WINDOW_LABEL[key]}))).map(w=><button key={w.key} type="button" role="radio" aria-checked={c.window===w.key} disabled={!c.date} onClick={()=>setW(id,{window:w.key})} style={{...chip(c.window===w.key),opacity:c.date?1:0.5,cursor:c.date?"pointer":"default"}}>{w.label}</button>)}</div></>}
            <label htmlFor={`notes-${id}`} style={{fontSize:13,fontWeight:600,display:"block",marginBottom:4}}>Notes for {sl.name} (optional)</label>
            <textarea id={`notes-${id}`} aria-describedby={`notes-${id}-hint notes-${id}-count`} maxLength={NOTES_MAX} style={{...s.ta,minHeight:64}} value={(when[id]?.notes)||""} onChange={e=>setW(id,{notes:e.target.value.slice(0,NOTES_MAX)})}/>
            <div style={{display:"flex",justifyContent:"space-between",gap:8,fontSize:12,color:t.mut,marginTop:4}}><span id={`notes-${id}-hint`}>e.g. message on the cake, allergies, gate code</span><span id={`notes-${id}-count`} aria-live="polite">{c.notes.length}/{NOTES_MAX}</span></div>
          </section>;})}
        {sum.splits&&<div style={{...s.tip,background:"#eff6ff",color:"#1e40af",marginBottom:12}}>This will be sent as {sum.bakers.length} separate orders, one to each baker.{method==="delivery"?" Each baker charges their own delivery fee.":""}</div>}
        <div style={{...s.card,padding:14}}>
          {sum.splits?sum.bakers.map(b=><div key={b.seller.id} style={{marginBottom:10,paddingBottom:8,borderBottom:`1px dashed ${t.bdr}`}}>
            <div style={{fontWeight:600,fontSize:13,marginBottom:4}}>{b.seller.name}</div>
            <div style={{display:"flex",justifyContent:"space-between",fontSize:13,marginBottom:4,color:t.mut}}><span>Items</span><span>{money(b.subtotal)}</span></div>
            {method==="delivery"&&<div style={{display:"flex",justifyContent:"space-between",fontSize:13,marginBottom:4,color:t.mut}}><span>Delivery</span><span>{b.fee>0?money(b.fee):"Free"}</span></div>}
          </div>):<>
            <div style={{display:"flex",justifyContent:"space-between",fontSize:13,marginBottom:4}}><span>Subtotal</span><span>{money(sum.subtotal)}</span></div>
            {method==="delivery"&&<div style={{display:"flex",justifyContent:"space-between",fontSize:13,marginBottom:4}}><span>Delivery</span><span>{sum.fee>0?money(sum.fee):"Free"}</span></div>}
          </>}
          <div style={{display:"flex",justifyContent:"space-between",fontWeight:700,fontSize:16,paddingTop:8,borderTop:`1px solid ${t.bdr}`}}><span>Total</span><span style={{color:t.pri}}>{money(sum.total)}</span></div>
        </div>
        {(()=>{const open=sum.bakers.filter(b=>!pausedIds.includes(b.seller.id));const missing=open.filter(b=>{const c=choiceFor(b.seller);return!c.date||!c.window;}).map(b=>b.seller.name);const names=missing.length>1?missing.slice(0,-1).join(", ")+" and "+missing[missing.length-1]:missing[0];const outNames=outKitchens.map(k=>k.name);const noArea=method==="delivery"&&!(chosenSuburb&&Number.isFinite(chosenSuburb.lat)&&Number.isFinite(chosenSuburb.lng));const blocked=missing.length>0||outNames.length>0||noArea;
        const hint=noArea?"Choose your area for delivery (tap Change above).":outNames.length?`${outNames.join(" and ")} ${outNames.length>1?"don't":"doesn't"} deliver to ${chosenSuburb?.name}. Choose Pickup or remove ${outNames.length>1?"their":"its"} items.`:`Choose a date and time for ${names}`;
        return<>{blocked&&<div id="place-hint" role="status" style={{fontSize:13,color:"#92400e",fontWeight:600,marginTop:14}}>{hint}</div>}
        <button aria-describedby={blocked?"place-hint":undefined} style={{...s.btn(true),minHeight:44,marginTop:blocked?8:14,opacity:placing||blocked?0.5:1}} disabled={placing||blocked} onClick={async()=>{if(placing||blocked)return;if(method==="delivery"&&!addr.trim()){showError("Please enter a delivery address");return;}setPlacing(true);const p=await refreshPaused();const paused=cart.filter(c=>(p??pausedIds).includes(c.seller.id)).map(c=>c.seller);if(paused.length){setPlacing(false);showError(pausedError([...new Map(paused.map(k=>[k.id,k])).values()]));return;}const fulfil=Object.fromEntries(open.map(b=>{const c=choiceFor(b.seller);return[b.seller.id,{date:c.date,window:c.window,notes:c.notes.trim()}];}));const ok=await placeOrder(cart,method,addr,fulfil);if(ok){setOrder({method,total:sum.total,kitchens:open.map(b=>({id:b.seller.id,name:b.seller.name,...fulfil[b.seller.id]}))});setCart([]);setWhen({});}else{setPlacing(false);refreshPaused();}}}>{placing?"Placing order…":`Place Order · ${money(sum.total)}`}</button></>;})()}
      </div>}</div></>;
  };
