import { useContext } from "react";
import { AppCtx } from "../appContext.js";
import { CATS, CUISINES, t } from "../theme.js";
import { kitchenTier, tierCardStyle } from "../lib/badges.js";
import { useKitchenBadges } from "../lib/useKitchenBadges.js";
import { BadgeAbout, BadgeIcons } from "./BadgeRow.jsx";
import { SellerCardSkeleton, Stars } from "../ui.jsx";

const RADIUS_STOPS = [5, 10, 25, 50];

export const Browse=()=>{const {bp,catF,go,radius,s,sellersLoading,sellersBeyond,sellersWithDist,setCatF,setRadius,setSort,sort}=useContext(AppCtx);
    let list=sellersWithDist.filter(x=>{const mc=catF==="All"||x.menu.some(m=>m.category===catF);return mc;});
    // The nearest kitchen beyond the slider (same category filter), and the slider stop that reaches it.
    // Only offered as a jump when a stop reaches it (50 km max); further away we just say how far (QA).
    const nextKm=(()=>{const d=sellersBeyond.filter(x=>catF==="All"||x.menu.some(m=>m.category===catF)).map(x=>x.dist).sort((a,b)=>a-b)[0];if(d==null)return null;const stop=RADIUS_STOPS.find(k=>k>=d);return{dist:d,km:stop??50,reach:stop!=null};})();
    const stopIdx=Math.max(0,RADIUS_STOPS.findIndex(k=>k>=radius));
    if(sort==="distance")list.sort((a,b)=>a.dist-b.dist);else list.sort((a,b)=>b.rating-a.rating);list.sort((a,b)=>(a.orders_paused?1:0)-(b.orders_paused?1:0));// paused kitchens last (Product P2)
    return<>
      <div className="hb-noscroll" style={{padding:`0 ${s.px}px`,display:"flex",gap:6,overflowX:"auto"}}>{["All",...CATS].map(c=><button key={c} onClick={()=>setCatF(c)} style={{...s.btnS(catF===c),whiteSpace:"nowrap",flexShrink:0}}>{c}</button>)}</div>
      <div style={{padding:`8px ${s.px}px 4px`,display:"flex",gap:6,alignItems:"center"}}><span style={{fontSize:11,color:t.mut}}>Sort:</span>{[["distance","Nearest"],["rating","Top Rated"]].map(([k,l])=><button key={k} onClick={()=>setSort(k)} style={{...s.btnS(sort===k),padding:"3px 10px",fontSize:11}}>{l}</button>)}</div>
      <div style={{padding:`4px ${s.px}px 4px`,display:"flex",flexWrap:"wrap",columnGap:10,rowGap:0,alignItems:"center"}}>{/* Distance slider (owner request): snaps to 5, 10, 25 and 50 km. On phones it gets its
        own full-width row (QA). */}
        <label htmlFor="browse-radius" style={{fontSize:13,fontWeight:600,whiteSpace:"nowrap",minWidth:92}}>Within {radius} km</label>
        <div style={{flex:bp.mobile?"1 1 100%":"1 1 200px",order:bp.mobile?3:1,paddingBottom:4}}>
          <input id="browse-radius" type="range" min={0} max={RADIUS_STOPS.length-1} step={1} value={stopIdx} onChange={e=>setRadius(RADIUS_STOPS[Number(e.target.value)])} aria-valuetext={`${radius} km`}
            style={{width:"100%",height:44,margin:0,accentColor:t.pri,cursor:"pointer",background:"transparent",display:"block"}}/>
          <div aria-hidden="true" style={{display:"flex",justifyContent:"space-between",fontSize:11,color:t.mut,padding:"0 2px"}}>{RADIUS_STOPS.map(k=><span key={k} style={{fontWeight:k===radius?700:400,color:k===radius?t.txt:t.mut}}>{k}</span>)}</div>
        </div>
        <span style={{fontSize:12,color:t.mut,whiteSpace:"nowrap",order:2,marginLeft:bp.mobile?"auto":0}}>{list.length} baker{list.length===1?"":"s"}</span></div>
      <div style={{...s.sec,marginTop:8}}>
        {sellersLoading&&<div style={s.grid}>{[0,1,2,3].map(i=><SellerCardSkeleton key={i}/>)}</div>}
        {!sellersLoading&&list.length===0&&<div style={{textAlign:"center",padding:40,color:t.mut}}><div style={{fontSize:44,marginBottom:8}}>🍰</div>{nextKm&&nextKm.km>radius?<><div style={{fontWeight:600}}>The nearest baker is {nextKm.dist} km away.</div>{nextKm.reach?<button onClick={()=>setRadius(nextKm.km)} style={{...s.btnS(true),minHeight:44,marginTop:12}}>Show within {nextKm.km} km</button>:<div style={{fontSize:13,marginTop:4}}>That's further than 50 km. Try a different suburb or be the first to sell!</div>}</>:<><div style={{fontWeight:600}}>No bakers found nearby</div><div style={{fontSize:13,marginTop:4}}>Try a different suburb or be the first to sell!</div></>}</div>}
        {!sellersLoading&&<div style={s.grid}>{list.map(x=><KitchenCard key={x.id} x={x} s={s} go={go}/>)}</div>}
        {!sellersLoading&&list.length>0&&list.length<=4&&(()=>{const next=nextKm&&nextKm.reach&&nextKm.km>radius?nextKm.km:null;return<div style={{textAlign:"center",padding:"18px 16px 4px",color:t.mut,fontSize:13,lineHeight:1.5}}>{next?<>That's everyone within {radius}km. <button onClick={()=>setRadius(next)} style={{background:"none",border:"none",color:t.acc,cursor:"pointer",fontSize:13,fontWeight:600,padding:"0 4px",minHeight:44}}>Try {next} km →</button></>:`That's everyone within ${radius}km of you.`}</div>;})()}
      </div>
    </>;
  };

// One kitchen on Browse. Badges are icons after the name (Product); tapping one explains it.
const KitchenCard=({x,s,go})=>{const tier=kitchenTier(x);const b=useKitchenBadges(x);
  return<div style={{...s.card,cursor:"pointer",...tierCardStyle(tier)}} onClick={()=>go({type:"seller",data:x})} onMouseEnter={e=>{const g=tierCardStyle(tier).boxShadow;e.currentTarget.style.boxShadow=g?`${g},${t.shLg}`:t.shLg}} onMouseLeave={e=>{e.currentTarget.style.boxShadow=tierCardStyle(tier).boxShadow||t.sh}}>
          <div style={{padding:16}}><div style={{display:"flex",gap:12,alignItems:"center"}}><div style={{width:52,height:52,borderRadius:14,background:t.priL,display:"flex",alignItems:"center",justifyContent:"center",fontSize:26,flexShrink:0,alignSelf:"flex-start",overflow:"hidden"}}>{x.shop_image_url?<img src={x.shop_image_url} alt="" style={{width:"100%",height:"100%",objectFit:"cover"}}/>:(x.avatar_emoji||"🍰")}</div>
            <div style={{flex:1,minWidth:0}}><div style={{fontWeight:700,fontSize:15,overflowWrap:"anywhere"}}><span>{x.name}</span><span style={{whiteSpace:"nowrap"}}>{"\u2060"/* word joiner: icons wrap with the last word */}<BadgeIcons b={b}/>{x.cuisine&&<span style={{fontSize:14,fontWeight:400,marginLeft:4}}>{CUISINES.find(c=>c.name===x.cuisine)?.flag}</span>}</span></div><BadgeAbout b={b}/><div style={{fontSize:12,color:t.mut,marginTop:1}}>{x.suburb}{x.dist>0&&x.dist<999?` · ${x.dist}km`:""}</div>                <div style={{marginTop:3}}><Stars r={x.rating}/> <span style={{fontSize:11,color:t.mut}}>{x.reviewCount>0?`(${x.reviewCount})`:""}</span></div></div></div>
            <div style={{display:"flex",gap:5,marginTop:10,flexWrap:"wrap"}}>{x.orders_paused&&<span style={s.badge("#fef3c7","#92400e")}>Not taking orders</span>}{x.pickup&&<span style={s.badge(t.okBg,"#166534")}>Pickup</span>}{x.delivery&&<span style={s.badge("#dbeafe","#1e40af")}>Delivery</span>}</div>
            <div style={{display:"flex",gap:4,marginTop:8}}>{x.menu.slice(0,3).map(m=><div key={m.id} style={{width:40,height:40,borderRadius:8,background:"#fef3c7",display:"flex",alignItems:"center",justifyContent:"center",fontSize:20,overflow:"hidden"}}>{m.image_url?<img src={m.image_url} alt="" style={{width:"100%",height:"100%",objectFit:"cover"}}/>:m.emoji}</div>)}{x.menu.length>3&&<div style={{width:40,height:40,borderRadius:8,background:t.bg,display:"flex",alignItems:"center",justifyContent:"center",fontSize:12,color:t.mut,fontWeight:600}}>+{x.menu.length-3}</div>}</div>
          </div></div>;};
