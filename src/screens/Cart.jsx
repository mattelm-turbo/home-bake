import { REPORT_DAYS } from "../lib/issues.js";
import { useContext, useEffect, useState } from "react";
import { AppCtx } from "../appContext.js";
import { cartSummary } from "../lib/orders.js";
import { inRange, outOfRangeMessage } from "../lib/delivery.js";
import { supabase } from "../supabaseClient";
import { NOTES_MAX, WINDOW_LABEL, fmtDate, fulfilLine, shopTimingLine, validDates, windowsFor } from "../lib/timing.js";
import { ic, t } from "../theme.js";
import { I, Food, EmptyIcon } from "../ui.jsx";
import { INSTRUCTIONS_MAX, addressLine, addressPayload, addressProblem, emptyAddress } from "../lib/address.js";
import { parseStreetLine, placesAvailable } from "../lib/places.js";
import { loadSuburbs, matchSuburb } from "../lib/suburbs.js";
import { AddressPicker } from "./AddressPicker.jsx";

export const Cart=()=>{const {cart,changeLocation,chosenSuburb,mobileHeader,money,order,pickSuburb,placeOrder,profile,rmCart,s,setCart,setOrder,setTab,showError,updQty}=useContext(AppCtx);const[method,setMethod]=useState("pickup");const[ad,setAd]=useState(emptyAddress);const setA=patch=>setAd(p=>({...p,...patch}));
    // Google address search (owner, 16 Dec): the address must be picked from the list (or come from the
    // profile); typed fields are the fallback when Google isn't set up or fails.
    const[manual,setManual]=useState(!placesAvailable());const[picked,setPicked]=useState(false);const[pickErr,setPickErr]=useState("");const[gFailed,setGFailed]=useState(false);
    const fromProfile=(()=>{const p=parseStreetLine(profile?.address);return p&&profile?.suburb&&chosenSuburb&&profile.suburb===chosenSuburb.name&&(profile.state||"")===(chosenSuburb.state||"")?{...p,postcode:/^\d{4}$/.test(profile?.postcode||"")?profile.postcode:""}:null;})();
    useEffect(()=>{if(method==="delivery"&&fromProfile&&!picked&&!ad.number){setAd(a=>({...a,...fromProfile}));setPicked(true);}
    // eslint-disable-next-line react-hooks/exhaustive-deps -- prefill once when Delivery is chosen
    },[method]);
    const onAddressPick=async p=>{setPickErr("");let m=null;try{m=matchSuburb(await loadSuburbs(),p.suburb,p.state);}catch{m=null;}
      if(!m){setPicked(false);setPickErr(`We couldn't match ${p.suburb||"that suburb"} to our list. Enter the address by hand and choose your area with Change.`);setManual(true);return;}
      pickSuburb(m);setAd(a=>({...a,unit:p.unit||a.unit,number:p.number,street:p.street,postcode:p.postcode}));setPicked(true);};const[placing,setPlacing]=useState(false);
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
      const items=await supabase.from("menu_items").select("id,price").in("id",cart.map(c=>c.item.id));
      return{prices:Object.fromEntries((items.data||[]).map(r=>[r.id,Number(r.price)])),paused:data.filter(r=>r.orders_paused).map(r=>r.id),live:Object.fromEntries(data.map(r=>[r.id,r])),full:full.error?null:(full.data||{})};};
    const[fullDates,setFullDates]=useState({});
    // Prices can change after an item went in the cart; the order is charged at the current price, so show it first.
    const[priceNotes,setPriceNotes]=useState({});
    const withPrices=(lines,prices)=>lines.map(c=>{const now=prices[c.item.id];return now!=null&&now!==Number(c.item.price)?{...c,item:{...c.item,price:now}}:c;});
    const applyPrices=prices=>{const changed=cart.filter(c=>prices[c.item.id]!=null&&prices[c.item.id]!==Number(c.item.price));if(!changed.length)return;
      setPriceNotes(p=>({...p,...Object.fromEntries(changed.map(c=>[c.item.id,{was:p[c.item.id]?.was??Number(c.item.price)}]))}));setCart(p=>withPrices(p,prices));};
    const apply=r=>{applyPrices(r.prices);setPausedIds(r.paused);setLiveK(r.live);if(r.full)setFullDates(r.full);};
    const refreshPaused=async()=>{const r=await fetchPaused(sellerIdsKey);if(r)apply(r);return r;};
    const itemIdsKey=cart.map(c=>c.item.id).sort().join(",");
    useEffect(()=>{let live=true;fetchPaused(sellerIdsKey).then(r=>{if(live&&r)apply(r);});return()=>{live=false;};
    // eslint-disable-next-line react-hooks/exhaustive-deps -- checked when the kitchens or items in the cart change, and again at checkout.
    },[sellerIdsKey,itemIdsKey]);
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
    if(order)return<>{mobileHeader}<div style={s.hdr}><span style={s.hdrT}>Confirmed!</span></div><div style={{...s.sec,maxWidth:500,margin:"0 auto",textAlign:"center",padding:"40px 20px"}}><EmptyIcon d={ic.check}/><div style={{fontSize:18,fontWeight:700,marginBottom:12}}>Order Placed</div>{(order.kitchens||[]).map(k=><div key={k.id} style={{...s.card,padding:14,marginBottom:10,textAlign:"left"}}><div style={{fontWeight:700,fontSize:14}}>{k.name}</div><div style={{fontSize:14,marginTop:4}}>{fulfilLine({method:order.method,fulfil_date:k.date,fulfil_window:k.window})}</div>{k.notes&&<div style={{fontSize:13,color:t.mut,marginTop:6,whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>Notes: {k.notes}</div>}</div>)}<div style={{height:6}}/><button style={s.btn(true)} onClick={()=>{setOrder(null);setTab("browse");}}>Back to Browsing</button></div></>;
    return<>{mobileHeader}<div style={s.hdr}><span style={s.hdrT}>Your Order</span></div><div style={{maxWidth:600,margin:"0 auto"}}>
      {cart.length===0?<div style={{textAlign:"center",padding:"50px 20px",color:t.mut}}><EmptyIcon d={ic.cart}/><div style={{fontWeight:600,color:"#1c1917"}}>Nothing here yet</div><button type="button" onClick={()=>setTab("browse")} style={{...s.btnOutline,marginTop:14}}>Browse bakers</button></div>:<div style={s.sec}>
        {pausedKitchens.map(k=><div key={k.id} role="alert" style={{...s.tip,background:"#fef3c7",color:"#92400e",marginBottom:10,display:"flex",alignItems:"center",gap:10}}><span style={{flex:1}}><b>{k.name}</b> is not currently accepting orders.</span><button onClick={()=>removeKitchen(k.id)} aria-label={`Remove ${k.name} items`} style={{...s.btnS(false),flexShrink:0,minHeight:44}}>Remove</button></div>)}
        {cart.map(({seller:sl,item,qty})=><div key={item.id} style={s.panel}><div style={{display:"flex",gap:10,alignItems:"center"}}><div style={{width:44,height:44,borderRadius:10,background:"#fef3c7",display:"flex",alignItems:"center",justifyContent:"center",fontSize:22,flexShrink:0,overflow:"hidden"}}>{item.image_url?<img src={item.image_url} alt="" style={{width:"100%",height:"100%",objectFit:"cover"}}/>:<Food e={item.emoji}/>}</div><div style={{flex:1}}><div style={{fontWeight:600,fontSize:13}}>{item.name}</div><div style={{fontSize:11,color:t.mut}}>{sl.name}{pausedIds.includes(sl.id)&&<span style={{color:"#92400e",fontWeight:600}}> · Not taking orders</span>}</div></div><div style={{display:"flex",alignItems:"center",gap:6}}><button aria-label={qty===1?`Remove ${item.name}`:`One fewer ${item.name}`} onClick={()=>qty===1?rmCart(item.id):updQty(item.id,-1)} style={{...s.btnS(false),padding:"2px 8px",fontSize:14,display:"inline-flex",alignItems:"center",justifyContent:"center"}}>{qty===1?<I d={ic.x} s={14} c="currentColor"/>:"−"}</button><span style={{fontWeight:600,minWidth:16,textAlign:"center"}}>{qty}</span><button onClick={()=>updQty(item.id,1)} style={{...s.btnS(false),padding:"2px 8px",fontSize:14}}>+</button></div><span style={{fontWeight:700,color:t.pri,fontSize:14,minWidth:48,textAlign:"right"}}>{money(item.price*qty)}</span></div></div>)}
        {(()=>{const notes=cart.filter(c=>priceNotes[c.item.id]&&priceNotes[c.item.id].was!==Number(c.item.price));return notes.length>0&&<div role="status" style={{...s.tip,background:"#fef3c7",color:"#92400e",marginBottom:10}}>{notes.map(c=><div key={c.item.id}>The price of <b>{c.item.name}</b> has changed from {money(priceNotes[c.item.id].was)} to {money(c.item.price)}.</div>)}</div>;})()}
        <div style={{marginTop:14,fontWeight:600,fontSize:14,marginBottom:8}}>Fulfilment</div>
        <div style={{display:"flex",gap:8,marginBottom:12}}><button onClick={()=>setMethod("pickup")} aria-pressed={method==="pickup"} style={{...s.chip(method==="pickup"),flex:1,fontSize:14,display:"flex",alignItems:"center",justifyContent:"center",gap:6}}><I d={ic.bag} s={16}/>Pickup</button>{canDel&&<button onClick={()=>setMethod("delivery")} aria-pressed={method==="delivery"} style={{...s.chip(method==="delivery"),flex:1,fontSize:14,display:"flex",alignItems:"center",justifyContent:"center",gap:6}}><I d={ic.truck} s={16}/>Delivery {(()=>{const f=cartSummary(cart.map(c=>({...c,seller:kitchenOf(c.seller)})),"delivery",chosenSuburb).fee;return f>0?`+${money(f)}`:"· Free";})()}</button>}</div>
        {method==="delivery"&&<><fieldset style={{border:"none",padding:0,margin:"0 0 6px"}}><legend style={{fontSize:13,fontWeight:600,marginBottom:6,padding:0}}>Delivery address</legend>
          {!manual&&<div style={{marginBottom:8}}>
            <AddressPicker label="Search your address *" initial={picked&&ad.number?`${ad.number} ${ad.street}, ${chosenSuburb?.name||""} ${chosenSuburb?.state||""} ${ad.postcode}`.trim():""} onPick={onAddressPick} onEdit={()=>setPicked(false)} onFail={()=>{setGFailed(true);setManual(true);}} inputStyle={{...s.inp,minHeight:44}}/>
            <div style={{display:"flex",gap:8,alignItems:"flex-end",marginTop:8}}>
              <div style={{flex:"0 0 96px"}}><label htmlFor="ad-unit" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Unit</label><input id="ad-unit" style={{...s.inp,minHeight:44}} autoComplete="address-line2" maxLength={10} placeholder="4" value={ad.unit} onChange={e=>setA({unit:e.target.value})}/></div>
              <button type="button" onClick={()=>setManual(true)} style={{background:"none",border:"none",padding:"0 4px",minHeight:44,color:"#9a3412",fontWeight:600,fontSize:13,textDecoration:"underline",cursor:"pointer"}}>Enter address by hand</button>
            </div>
          </div>}
          {pickErr&&<div role="status" style={{fontSize:13,color:"#92400e",marginBottom:8}}>{pickErr}</div>}
          <div role="status" style={{fontSize:13,color:t.mut,marginBottom:gFailed&&manual?8:0}}>{gFailed&&manual?"Address search isn't working right now. Enter your address below.":""}</div>
          {manual&&<><div style={{display:"flex",gap:8,marginBottom:8}}>
            <div style={{flex:"0 0 72px"}}><label htmlFor="ad-unit" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Unit</label><input id="ad-unit" style={{...s.inp,minHeight:44}} autoComplete="address-line2" maxLength={10} placeholder="4" value={ad.unit} onChange={e=>setA({unit:e.target.value})}/></div>
            <div style={{flex:"0 0 84px"}}><label htmlFor="ad-no" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Number *</label><input id="ad-no" style={{...s.inp,minHeight:44}} maxLength={10} placeholder="12" value={ad.number} onChange={e=>setA({number:e.target.value})}/></div>
            <div style={{flex:"1 1 auto",minWidth:0}}><label htmlFor="ad-street" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Street *</label><input id="ad-street" style={{...s.inp,minHeight:44}} autoComplete="address-line1" maxLength={80} placeholder="Baker St" value={ad.street} onChange={e=>setA({street:e.target.value})}/></div>
          </div>
          <div style={{display:"flex",gap:8,alignItems:"flex-end",marginBottom:8}}>
            <div style={{flex:"1 1 auto",minWidth:0}}><div style={{fontSize:12,fontWeight:600,marginBottom:4}}>Suburb</div><div style={{...s.inp,minHeight:44,display:"flex",alignItems:"center",background:t.bg,color:chosenSuburb?t.txt:t.mut}}>{chosenSuburb?`${chosenSuburb.name}, ${chosenSuburb.state||""}`:"Not chosen"}</div></div>
            <div style={{flex:"0 0 96px"}}><label htmlFor="ad-pc" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Postcode *</label><input id="ad-pc" style={{...s.inp,minHeight:44}} inputMode="numeric" autoComplete="postal-code" maxLength={4} placeholder="6008" value={ad.postcode} onChange={e=>setA({postcode:e.target.value.replace(/\D/g,"").slice(0,4)})}/></div>
          </div></>}
          <label htmlFor="ad-note" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Delivery instructions (optional)</label>
          <textarea id="ad-note" aria-describedby="ad-note-count" maxLength={INSTRUCTIONS_MAX} style={{...s.ta,minHeight:56}} placeholder="e.g. side gate, leave at the door" value={ad.instructions} onChange={e=>setA({instructions:e.target.value.slice(0,INSTRUCTIONS_MAX)})}/>
          <div id="ad-note-count" aria-live="polite" style={{fontSize:12,color:t.mut,textAlign:"right",marginTop:2}}>{ad.instructions.length}/{INSTRUCTIONS_MAX}</div>
        </fieldset>
        {/* Product P2: the radius is checked against this area, so say which one it is. */}
        <div id="deliver-area" style={{fontSize:13,color:t.mut,marginBottom:12,display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}><span>{!chosenSuburb?"No delivery area chosen.":chosenSuburb.name&&chosenSuburb.name!=="Current location"?`Delivering to the ${chosenSuburb.name} area.`:"Delivering near your current location."}</span><button type="button" onClick={changeLocation} style={{background:"none",border:"none",padding:"0 4px",minHeight:44,color:"#9a3412",fontWeight:600,fontSize:13,textDecoration:"underline",cursor:"pointer"}}>Change</button></div></>}
        {outKitchens.map(k=><div key={k.id} role="alert" style={{...s.tip,background:"#fef3c7",color:"#92400e",marginBottom:10,display:"flex",alignItems:"center",gap:10}}><span style={{flex:1}}>{outOfRangeMessage(k,chosenSuburb)}</span><button onClick={()=>removeKitchen(k.id)} aria-label={`Remove ${k.name} items`} style={{...s.btnS(false),flexShrink:0,minHeight:44}}>Remove</button></div>)}
        {sum.bakers.map(b=>{const sl=b.seller;if(pausedIds.includes(sl.id))return null;const c=choiceFor(sl);const id=sl.id;const showAll=moreDates[id];const shown=showAll?c.dates:c.dates.slice(0,6);const chip=on=>({minHeight:44,padding:"0 12px",borderRadius:22,fontSize:13,fontWeight:600,cursor:"pointer",border:`1.5px solid ${on?t.pri:t.bdr}`,background:on?t.pri:t.card,color:on?"#fff":t.txt,whiteSpace:"nowrap"});
          return<section key={id} aria-labelledby={`when-${id}`} style={s.panel}>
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
            <div style={{display:"flex",justifyContent:"space-between",gap:8,fontSize:12,color:t.mut,marginTop:4}}><span id={`notes-${id}-hint`}>e.g. message on the cake, allergies</span><span id={`notes-${id}-count`} aria-live="polite">{c.notes.length}/{NOTES_MAX}</span></div>
          </section>;})}
        {sum.splits&&<div style={{...s.tip,background:"#eff6ff",color:"#1e40af",marginBottom:12}}>This will be sent as {sum.bakers.length} separate orders, one to each baker.{method==="delivery"?" Each baker charges their own delivery fee.":""}</div>}
        <div style={s.panel}>
          {sum.splits?sum.bakers.map(b=><div key={b.seller.id} style={{marginBottom:10,paddingBottom:8,borderBottom:`1px dashed ${t.bdr}`}}>
            <div style={{fontWeight:600,fontSize:13,marginBottom:4}}>{b.seller.name}</div>
            <div style={{display:"flex",justifyContent:"space-between",fontSize:13,marginBottom:4,color:t.mut}}><span>Items</span><span>{money(b.subtotal)}</span></div>
            {method==="delivery"&&<div style={{display:"flex",justifyContent:"space-between",fontSize:13,marginBottom:4,color:t.mut}}><span>Delivery</span><span>{b.fee>0?money(b.fee):"Free"}</span></div>}
          </div>):<>
            <div style={{display:"flex",justifyContent:"space-between",fontSize:13,marginBottom:4}}><span>Subtotal</span><span>{money(sum.subtotal)}</span></div>
            {method==="delivery"&&<div style={{display:"flex",justifyContent:"space-between",fontSize:13,marginBottom:4}}><span>Delivery</span><span>{sum.fee>0?money(sum.fee):"Free"}</span></div>}
          </>}
          <div style={{display:"flex",justifyContent:"space-between",fontWeight:700,fontSize:16,paddingTop:8,borderTop:`1px solid ${t.bdr}`}}><span>Total</span><span style={s.price}>{money(sum.total)}</span></div>
        </div>
        {(()=>{const open=sum.bakers.filter(b=>!pausedIds.includes(b.seller.id));const missing=open.filter(b=>{const c=choiceFor(b.seller);return!c.date||!c.window;}).map(b=>b.seller.name);const names=missing.length>1?missing.slice(0,-1).join(", ")+" and "+missing[missing.length-1]:missing[0];const outNames=outKitchens.map(k=>k.name);const noArea=method==="delivery"&&!(chosenSuburb&&Number.isFinite(chosenSuburb.lat)&&Number.isFinite(chosenSuburb.lng));const adProblem=method==="delivery"&&!noArea?(!manual&&!picked?"Pick your address from the list":addressProblem(ad)):"";const blocked=missing.length>0||outNames.length>0||noArea||!!adProblem;
        const hint=noArea?"Choose your area for delivery (tap Change above).":adProblem?`${adProblem}.`:outNames.length?`${outNames.join(" and ")} ${outNames.length>1?"don't":"doesn't"} deliver to ${chosenSuburb?.name}. Choose Pickup or remove ${outNames.length>1?"their":"its"} items.`:`Choose a date and time for ${names}`;
        const line=method==="delivery"&&!noArea&&!adProblem?addressLine(ad,chosenSuburb):"";
        return<>{line&&<div style={{fontSize:14,marginTop:14}}><span style={{color:t.mut}}>Delivering to: </span><strong>{line}</strong></div>}<div style={{fontSize:13,color:"#57534e",marginTop:14}}>If something's wrong, tell us within {REPORT_DAYS} days of getting your order.</div>{blocked&&<div id="place-hint" role="status" style={{fontSize:13,color:"#92400e",fontWeight:600,marginTop:14}}>{hint}</div>}
        <button aria-describedby={blocked?"place-hint":undefined} style={{...s.btn(true),minHeight:44,marginTop:blocked?8:14,opacity:placing||blocked?0.5:1}} disabled={placing||blocked} onClick={async()=>{if(placing||blocked)return;setPlacing(true);const live=await refreshPaused();const paused=cart.filter(c=>(live?.paused??pausedIds).includes(c.seller.id)).map(c=>c.seller);if(paused.length){setPlacing(false);showError(pausedError([...new Map(paused.map(k=>[k.id,k])).values()]));return;}
          // The price or delivery fee moved since this total was shown: show the new one before taking the order.
          if(live){const now=cartSummary(withPrices(cart,live.prices).map(c=>({...c,seller:{...c.seller,...(live.live[c.seller.id]||{})}})),method,chosenSuburb).total;
            if(Math.round(now*100)!==Math.round(sum.total*100)){setPlacing(false);showError(`Your total is now ${money(now)}. Check it, then tap Place Order again.`);return;}}
          const fulfil=Object.fromEntries(open.map(b=>{const c=choiceFor(b.seller);return[b.seller.id,{date:c.date,window:c.window,notes:c.notes.trim()}];}));const ok=await placeOrder(cart,method,line,fulfil,method==="delivery"?addressPayload(ad):null);if(ok){setOrder({method,total:sum.total,kitchens:open.map(b=>({id:b.seller.id,name:b.seller.name,...fulfil[b.seller.id]}))});setCart([]);setWhen({});}else{setPlacing(false);refreshPaused();}}}>{placing?"Placing order…":`Place Order · ${money(sum.total)}`}</button></>;})()}
      </div>}</div></>;
  };
