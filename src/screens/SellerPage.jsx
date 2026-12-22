import { useContext, useState } from "react";
import { useDialog } from "../lib/useDialog.js";
import { AppCtx } from "../appContext.js";
import { CUISINES, DISPLAY, ic, t } from "../theme.js";
import { kitchenTier, tierRing } from "../lib/badges.js";
import { BadgeRow } from "./BadgeRow.jsx";
import { shopTimingLine } from "../lib/timing.js";
import { deliveryBadge } from "../lib/delivery.js";
import { ChipRow, Contains, Cover, Food, I } from "../ui.jsx";

export const SellerPage=({x})=>{const {addCart,back,bp,chosenSuburb,mobileHeader,money,openLightbox,s}=useContext(AppCtx);const[mc,setMc]=useState("All");const[itemView,setItemView]=useState(null);
  const sheetRef=useDialog(!!itemView,()=>setItemView(null));
  const cats=["All",...new Set(x.menu.map(m=>m.category))];const items=mc==="All"?x.menu:x.menu.filter(m=>m.category===mc);
    const SH="0 1px 2px rgba(28,25,23,.06), 0 8px 24px rgba(28,25,23,.07)";const reviewsTxt=x.reviewCount>0?`★ ${Number(x.rating).toFixed(1)} (${x.reviewCount})`:"No reviews yet";
    const coverSrc=x.shop_image_url||x.menu.find(m=>m.image_url)?.image_url||null;
    return<>{mobileHeader}
      {/* Luxe block 2: full-bleed hero with a floating Back button; the header card overlaps it by 28px. */}
      <div style={{position:"relative"}}><Cover src={coverSrc} emoji={x.avatar_emoji} height={230}/>
        <button aria-label="Back" onClick={back} style={{position:"absolute",top:12,left:12,width:44,height:44,borderRadius:22,border:"none",background:"#fff",boxShadow:"0 2px 8px rgba(28,25,23,.18)",display:"flex",alignItems:"center",justifyContent:"center",cursor:"pointer",color:t.txt}}><I d={ic.back}/></button></div>
      <div style={s.sec}><div style={{position:"relative",marginTop:-28,background:t.card,borderRadius:20,padding:20,boxShadow:SH,marginBottom:20,...tierRing(kitchenTier(x))}}>
        <h1 style={{margin:"0 0 6px",fontFamily:DISPLAY,fontWeight:600,fontSize:26,lineHeight:1.2,overflowWrap:"anywhere"}}>{x.name}</h1>
        {(()=>{const flag=x.cuisine&&CUISINES.find(c=>c.name===x.cuisine);return(kitchenTier(x)||x.verified||flag)&&<div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center",margin:"0 0 4px"}}><BadgeRow kitchen={x} s={s} size={16} fontSize={12}/>{flag&&<span role="img" aria-label={flag.name} style={{fontSize:18,lineHeight:1}}>{flag.flag}</span>}</div>;})()}
        <div style={{fontSize:13,color:"#57534e"}}>{[x.suburb,x.dist>0&&x.dist<999?`${x.dist} km`:null,reviewsTxt].filter(Boolean).join(" · ")}</div>
        {x.orders_paused&&<div role="status" style={{...s.tip,background:"#fef3c7",color:"#92400e",fontWeight:600,margin:"12px 0 0"}}>This kitchen is not currently accepting orders</div>}
        {x.bio&&<p style={{fontSize:15,color:"#44403c",lineHeight:1.55,margin:"12px 0 0"}}>{x.bio}</p>}
        <hr style={{border:"none",borderTop:"1px solid #e7e5e4",margin:"16px 0 12px"}}/>
        <div style={{display:"flex",flexDirection:"column",gap:8,fontSize:13,color:"#44403c"}}>
          <div data-testid="shop-timing" style={{display:"flex",gap:8,alignItems:"center",fontWeight:600}}><I d={ic.clock} s={16}/>{shopTimingLine(x)}</div>
          {x.pickup&&<div style={{display:"flex",gap:8,alignItems:"center"}}><I d={ic.bag} s={16}/>Pickup</div>}
          {x.delivery&&<div style={{display:"flex",gap:8,alignItems:"center"}}><I d={ic.truck} s={16}/>{deliveryBadge(x,chosenSuburb,money).text}</div>}
        </div></div>
        <div style={{display:"flex",alignItems:"baseline",justifyContent:"space-between",marginBottom:10}}><h2 style={{margin:0,fontFamily:DISPLAY,fontWeight:600,fontSize:22}}>Menu</h2><span style={{fontSize:13,color:"#57534e"}}>{x.menu.length} item{x.menu.length===1?"":"s"}</span></div>
        <ChipRow style={{marginBottom:14}}>{cats.map(c=><button key={c} onClick={()=>setMc(c)} style={s.chip(mc===c)}>{c}</button>)}</ChipRow>
        <div style={{...s.menuGrid,gap:12}}>{items.map(item=><div key={item.id} style={{background:t.card,borderRadius:18,padding:12,boxShadow:SH,cursor:"pointer",display:"flex",gap:12}} onClick={()=>setItemView(item)}>
          <div style={{width:96,height:96,flexShrink:0}}><Cover src={item.image_url} emoji={item.emoji} height={96} radius={14} iconSize={52}/></div>
          <div style={{flex:1,minWidth:0,display:"flex",flexDirection:"column"}}><button type="button" aria-haspopup="dialog" style={{font:"inherit",fontWeight:600,fontSize:15,margin:"0 0 2px",padding:0,border:"none",background:"none",color:"inherit",textAlign:"left",cursor:"pointer"}}>{item.name}</button>{item.description&&<div style={{fontSize:13,color:"#57534e",lineHeight:1.45,marginBottom:4}}>{item.description}</div>}<Contains list={item.allergens} style={{marginBottom:6}}/>
            <div style={{marginTop:"auto",display:"flex",justifyContent:"space-between",alignItems:"center",gap:8}}>{item.sold_out?<><span style={{fontWeight:600,fontSize:16,color:t.mut,textDecoration:"line-through"}}>{money(item.price)}</span><span style={s.badge("#e7e5e4","#44403c")}>Sold out</span></>:<><span style={{fontWeight:600,fontSize:16,color:t.pri}}>{money(item.price)}</span>{!x.orders_paused&&<button onClick={e=>{e.stopPropagation();addCart(x,item);}} style={s.btnO()}>Add</button>}</>}</div></div></div>)}</div>
        <p style={{fontSize:12,color:"#57534e",lineHeight:1.5,margin:"16px 0 0"}}>Home kitchen. Sellers declare they've notified their local council. HomeBaked doesn't inspect kitchens.</p>
        {x.gallery?.length>0&&<>
          <div style={{fontWeight:700,fontSize:15,marginTop:20,marginBottom:10}}>Gallery</div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:8}}>
            {x.gallery.map((img,i)=><button type="button" key={img.id} aria-label={`Open photo${img.caption?`: ${img.caption}`:` ${i+1}`}`} onClick={()=>openLightbox(x.gallery,i)} style={{display:"block",width:"100%",border:"none",padding:"0 0 100%",position:"relative",borderRadius:12,overflow:"hidden",background:t.bg,cursor:"pointer"}}>
              <img src={img.image_url} alt={img.caption||""} style={{position:"absolute",inset:0,width:"100%",height:"100%",objectFit:"cover"}}/>
              {img.caption&&<div style={{position:"absolute",bottom:0,left:0,right:0,padding:"16px 8px 6px",background:"linear-gradient(transparent,rgba(0,0,0,0.6))",color:"#fff",fontSize:11,fontWeight:500}}>{img.caption}</div>}
            </button>)}
          </div>
        </>}
        {x.reviewList?.length>0&&<>
          <div style={{fontWeight:700,fontSize:15,marginTop:20,marginBottom:10}}>Reviews ({x.reviewCount})</div>
          <div style={{display:"flex",flexDirection:"column",gap:8}}>
            {x.reviewList.map(r=><div key={r.id} style={{...s.card,padding:14}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:4}}>
                <span style={{color:"#f59e0b",fontSize:15}}>{"★".repeat(r.rating)}{"☆".repeat(5-r.rating)}</span>
                <span style={{fontSize:11,color:t.mut}}>{new Date(r.created_at).toLocaleDateString("en-AU",{day:"numeric",month:"short",year:"numeric"})}</span>
              </div>
              {r.comment&&<p style={{fontSize:13,color:t.mut,margin:0,lineHeight:1.5}}>{r.comment}</p>}
            </div>)}
          </div>
        </>}
      </div>
      {itemView&&<div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:250,display:"flex",alignItems:bp.mobile?"flex-end":"center",justifyContent:"center",padding:bp.mobile?0:16}} onClick={()=>setItemView(null)}>
        <div ref={sheetRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={itemView.name} style={{outline:"none",width:"100%",maxWidth:440,maxHeight:"92vh",overflowY:"auto",background:t.card,borderRadius:bp.mobile?"20px 20px 0 0":t.r,boxShadow:"0 -8px 40px rgba(0,0,0,0.25)"}} onClick={e=>e.stopPropagation()}>
          <div style={{position:"relative"}}>
            {itemView.image_url
              ? <img src={itemView.image_url} alt="" style={{width:"100%",height:240,objectFit:"cover",display:"block",borderRadius:bp.mobile?"20px 20px 0 0":`${t.r} ${t.r} 0 0`}}/>
              : <div style={{width:"100%",height:200,background:"#fef3c7",display:"flex",alignItems:"center",justifyContent:"center",fontSize:88,borderRadius:bp.mobile?"20px 20px 0 0":`${t.r} ${t.r} 0 0`}}><Food e={itemView.emoji} size="45%"/></div>}
            <button onClick={()=>setItemView(null)} aria-label="Close" style={{position:"absolute",top:8,right:8,width:44,height:44,borderRadius:22,background:"rgba(0,0,0,0.5)",border:"none",cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center"}}><I d={ic.x} s={18} c="#fff"/></button>
          </div>
          <div style={{padding:20}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:12,marginBottom:4}}><div style={{fontWeight:700,fontSize:20}}>{itemView.name}</div><div style={{fontWeight:700,fontSize:20,color:t.pri,whiteSpace:"nowrap"}}>{money(itemView.price)}</div></div>
            <div style={{fontSize:11,fontWeight:600,color:t.mut,textTransform:"uppercase",letterSpacing:0.5,marginBottom:12}}>{itemView.category}</div>
            <p style={{fontSize:14,color:t.mut,lineHeight:1.6,margin:"0 0 16px"}}>{itemView.description||"No description provided."}</p>
            {itemView.allergens?.length>0&&<div style={{fontSize:13,fontWeight:600,marginBottom:6}}>Allergens</div>}
            <Contains list={itemView.allergens} style={{marginBottom:18}}/>
            {itemView.sold_out?<div role="status" style={{...s.tip,background:"#e7e5e4",color:"#44403c",fontWeight:600,textAlign:"center"}}>Sold out</div>:x.orders_paused?<div role="status" style={{...s.tip,background:"#fef3c7",color:"#92400e",fontWeight:600,textAlign:"center"}}>This kitchen is not currently accepting orders</div>:<button style={{...s.btn(true),minHeight:44}} onClick={()=>addCart(x,itemView)}>+ Add to Order · {money(itemView.price)}</button>}
          </div>
        </div>
      </div>}
    </>;
  };
