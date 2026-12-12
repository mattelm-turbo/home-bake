import { useContext, useEffect, useState } from "react";
import { AppCtx } from "../appContext.js";
import { ic, t } from "../theme.js";
import { badgeSrc, kitchenTier } from "../lib/badges.js";
import { shopTimingLine } from "../lib/timing.js";
import { I, Stars } from "../ui.jsx";

export const SellerPage=({x})=>{const {addCart,back,bp,mobileHeader,money,openLightbox,s}=useContext(AppCtx);const[mc,setMc]=useState("All");const[itemView,setItemView]=useState(null);
  // Esc closes the item sheet, like the Admin sheets (Product P2).
  useEffect(()=>{if(!itemView)return;const onKey=e=>{if(e.key==="Escape")setItemView(null);};window.addEventListener("keydown",onKey);return()=>window.removeEventListener("keydown",onKey);},[itemView]);const cats=["All",...new Set(x.menu.map(m=>m.category))];const items=mc==="All"?x.menu:x.menu.filter(m=>m.category===mc);
    return<>{mobileHeader}<div style={s.hdr}><button aria-label="Back" style={s.bck} onClick={back}><I d={ic.back}/></button><span style={s.hdrT}>{x.name}</span></div>
      <div style={s.sec}><div style={{...s.card,padding:bp.mobile?18:24,marginBottom:16,...(kitchenTier(x)?{border:`2px solid ${kitchenTier(x).border}`}:{})}}><div style={{display:"flex",gap:14,alignItems:"center",marginBottom:10}}><div style={{width:bp.mobile?60:72,height:bp.mobile?60:72,borderRadius:18,background:t.priL,display:"flex",alignItems:"center",justifyContent:"center",fontSize:bp.mobile?30:36,overflow:"hidden"}}>{x.shop_image_url?<img src={x.shop_image_url} alt="" style={{width:"100%",height:"100%",objectFit:"cover"}}/>:(x.avatar_emoji||"🍰")}</div>
        <div><div style={{fontWeight:700,fontSize:bp.mobile?17:20}}>{x.name}</div>{(kitchenTier(x)||x.verified)&&<div style={{display:"flex",gap:6,flexWrap:"wrap",margin:"4px 0"}}>{kitchenTier(x)&&<span style={{...s.badge(kitchenTier(x).bg,kitchenTier(x).fg),fontSize:12}}><img src={badgeSrc(kitchenTier(x).key)} alt="" width={24} height={24}/>{kitchenTier(x).label}</span>}{x.verified&&<span style={{...s.badge("#dbeafe","#1e3a8a"),fontSize:12}}><img src={badgeSrc("verified")} alt="" width={24} height={24}/>Verified</span>}</div>}<div style={{fontSize:13,color:t.mut}}>{x.suburb}, {x.state}{x.dist>0&&x.dist<999?` · ${x.dist}km`:""}</div><Stars r={x.rating}/> <span style={{fontSize:11,color:t.mut}}>{x.reviewCount>0?`(${x.reviewCount} reviews)`:""}</span></div></div>
        {x.orders_paused&&<div role="status" style={{...s.tip,background:"#fef3c7",color:"#92400e",fontWeight:600,marginBottom:10}}>This kitchen is not currently accepting orders</div>}<p style={{fontSize:14,color:t.mut,lineHeight:1.6,margin:"0 0 10px"}}>{x.bio}</p><p style={{fontSize:12,color:t.mut,lineHeight:1.5,margin:"0 0 10px"}}>Home kitchen. Sellers declare they've notified their local council. HomeBaked doesn't inspect kitchens.</p><p data-testid="shop-timing" style={{fontSize:13,color:"#44403c",fontWeight:600,margin:"0 0 10px"}}>{shopTimingLine(x)}</p><div style={{display:"flex",gap:5}}>{x.pickup&&<span style={s.badge(t.okBg,"#166534")}>📦 Pickup</span>}{x.delivery&&<span style={s.badge("#dbeafe","#1e40af")}>🚗 Delivery</span>}</div></div>
        <div style={{fontWeight:700,fontSize:15,marginBottom:8}}>Menu</div><div className="hb-noscroll" style={{display:"flex",gap:6,overflowX:"auto",marginBottom:12}}>{cats.map(c=><button key={c} onClick={()=>setMc(c)} style={{...s.btnS(mc===c),whiteSpace:"nowrap",flexShrink:0}}>{c}</button>)}</div>
        <div style={s.menuGrid}>{items.map(item=><div key={item.id} style={{...s.card,cursor:"pointer"}} onClick={()=>setItemView(item)}><div style={{padding:14}}><div style={{display:"flex",gap:12}}><div style={{width:68,height:68,borderRadius:12,background:"#fef3c7",display:"flex",alignItems:"center",justifyContent:"center",fontSize:34,flexShrink:0,overflow:"hidden"}}>{item.image_url?<img src={item.image_url} alt="" style={{width:"100%",height:"100%",objectFit:"cover"}}/>:item.emoji}</div>
          <div style={{flex:1}}><div style={{fontWeight:600,fontSize:14,marginBottom:2}}>{item.name}</div><div style={{fontSize:12,color:t.mut,lineHeight:1.5,marginBottom:4}}>{item.description}</div>{item.allergens?.length>0&&<div style={{marginBottom:4}}>{item.allergens.map(a=><span key={a} style={s.tag}>⚠ {a}</span>)}</div>}<div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}><span style={{fontWeight:700,fontSize:17,color:item.sold_out?t.mut:t.pri}}>{money(item.price)}</span>{item.sold_out?<span style={s.badge("#e7e5e4","#44403c")}>Sold out</span>:!x.orders_paused&&<button onClick={e=>{e.stopPropagation();addCart(x,item);}} style={s.btnS(true)}>+ Add</button>}</div></div></div></div></div>)}</div>
        {x.gallery?.length>0&&<>
          <div style={{fontWeight:700,fontSize:15,marginTop:20,marginBottom:10}}>Gallery</div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:8}}>
            {x.gallery.map((img,i)=><div key={img.id} onClick={()=>openLightbox(x.gallery,i)} style={{position:"relative",paddingBottom:"100%",borderRadius:12,overflow:"hidden",background:t.bg,cursor:"pointer"}}>
              <img src={img.image_url} alt={img.caption||""} style={{position:"absolute",inset:0,width:"100%",height:"100%",objectFit:"cover"}}/>
              {img.caption&&<div style={{position:"absolute",bottom:0,left:0,right:0,padding:"16px 8px 6px",background:"linear-gradient(transparent,rgba(0,0,0,0.6))",color:"#fff",fontSize:11,fontWeight:500}}>{img.caption}</div>}
            </div>)}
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
        <div role="dialog" aria-modal="true" aria-label={itemView.name} style={{width:"100%",maxWidth:440,maxHeight:"92vh",overflowY:"auto",background:t.card,borderRadius:bp.mobile?"20px 20px 0 0":t.r,boxShadow:"0 -8px 40px rgba(0,0,0,0.25)"}} onClick={e=>e.stopPropagation()}>
          <div style={{position:"relative"}}>
            {itemView.image_url
              ? <img src={itemView.image_url} alt="" style={{width:"100%",height:240,objectFit:"cover",display:"block",borderRadius:bp.mobile?"20px 20px 0 0":`${t.r} ${t.r} 0 0`}}/>
              : <div style={{width:"100%",height:200,background:"#fef3c7",display:"flex",alignItems:"center",justifyContent:"center",fontSize:88,borderRadius:bp.mobile?"20px 20px 0 0":`${t.r} ${t.r} 0 0`}}>{itemView.emoji}</div>}
            <button onClick={()=>setItemView(null)} aria-label="Close" style={{position:"absolute",top:12,right:12,width:34,height:34,borderRadius:17,background:"rgba(0,0,0,0.5)",border:"none",cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center"}}><I d={ic.x} s={18} c="#fff"/></button>
          </div>
          <div style={{padding:20}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:12,marginBottom:4}}><div style={{fontWeight:700,fontSize:20}}>{itemView.name}</div><div style={{fontWeight:700,fontSize:20,color:t.pri,whiteSpace:"nowrap"}}>{money(itemView.price)}</div></div>
            <div style={{fontSize:11,fontWeight:600,color:t.mut,textTransform:"uppercase",letterSpacing:0.5,marginBottom:12}}>{itemView.category}</div>
            <p style={{fontSize:14,color:t.mut,lineHeight:1.6,margin:"0 0 16px"}}>{itemView.description||"No description provided."}</p>
            <div style={{fontSize:13,fontWeight:600,marginBottom:6}}>Allergens</div>
            {itemView.allergens?.length>0
              ? <div style={{display:"flex",flexWrap:"wrap",gap:6,marginBottom:18}}>{itemView.allergens.map(a=><span key={a} style={s.badge("#fef3c7","#92400e")}>⚠ {a}</span>)}</div>
              : <div style={{fontSize:13,color:t.mut,marginBottom:18}}>No allergens listed for this item.</div>}
            {itemView.sold_out?<div role="status" style={{...s.tip,background:"#e7e5e4",color:"#44403c",fontWeight:600,textAlign:"center"}}>Sold out</div>:x.orders_paused?<div role="status" style={{...s.tip,background:"#fef3c7",color:"#92400e",fontWeight:600,textAlign:"center"}}>This kitchen is not currently accepting orders</div>:<button style={s.btn(true)} onClick={()=>addCart(x,itemView)}>+ Add to Order · {money(itemView.price)}</button>}
          </div>
        </div>
      </div>}
    </>;
  };
