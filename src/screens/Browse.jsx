import { useContext } from "react";
import { AppCtx } from "../appContext.js";
import { CATS, CUISINES, DISPLAY, fs, t } from "../theme.js";
import { kitchenTier, tierRing } from "../lib/badges.js";
import { useKitchenBadges } from "../lib/useKitchenBadges.js";
import { BadgeAbout, BadgeIcons } from "./BadgeRow.jsx";
import { ChipRow, Cover, EmptyIcon, MethodPill, SellerCardSkeleton } from "../ui.jsx";

const RADIUS_MAX = 50;

export const Browse=()=>{const {bp,catF,go,radius,s,loadSellers,sellersError,sellersLoading,sellersBeyond,sellersWithDist,setCatF,setRadius,setSort,sort}=useContext(AppCtx);
    let list=sellersWithDist.filter(x=>{const mc=catF==="All"||x.menu.some(m=>m.category===catF);return mc;});
    // The nearest kitchen beyond the slider (same category filter), and the slider stop that reaches it.
    // Only offered as a jump when a stop reaches it (50 km max); further away we just say how far (QA).
    const nextKm=(()=>{const d=sellersBeyond.filter(x=>catF==="All"||x.menu.some(m=>m.category===catF)).map(x=>x.dist).sort((a,b)=>a-b)[0];if(d==null)return null;const km=Math.max(1,Math.ceil(d));return{dist:d,km:Math.min(km,RADIUS_MAX),reach:km<=RADIUS_MAX};})();
    if(sort==="distance")list.sort((a,b)=>a.dist-b.dist);else list.sort((a,b)=>b.rating-a.rating);list.sort((a,b)=>(a.orders_paused?1:0)-(b.orders_paused?1:0));// paused kitchens last (Product P2)
    return<>
      <ChipRow pad={s.px}>{["All",...CATS].map(c=><button key={c} onClick={()=>setCatF(c)} style={s.chip(catF===c)}>{c}</button>)}</ChipRow>
      {/* Luxe block 2: count heading + compact sort (replaces the Sort chip row). */}
      <div style={{padding:`14px ${s.px}px 0`,display:"flex",alignItems:"center",justifyContent:"space-between",gap:12}}>
        <h2 style={{margin:0,fontFamily:DISPLAY,fontWeight:600,fontSize:20,lineHeight:1.2,fontVariantNumeric:"lining-nums"}}>{sellersLoading?"Finding bakers…":sellersError&&!list.length?"Bakers near you":`${list.length} baker${list.length===1?"":"s"} near you`}</h2>
        <label style={{position:"relative",display:"inline-flex",alignItems:"center",flexShrink:0}}><span style={{position:"absolute",width:1,height:1,overflow:"hidden",clip:"rect(0 0 0 0)"}}>Sort by</span>
          <select value={sort} onChange={e=>setSort(e.target.value)} style={{appearance:"none",WebkitAppearance:"none",minHeight:44,padding:"0 30px 0 12px",borderRadius:t.rs,border:"1px solid #e7e5e4",background:"#fff",color:"#44403c",fontWeight:600,fontSize:fs.sm,fontFamily:"inherit",cursor:"pointer"}}>
            <option value="distance">Nearest</option><option value="rating">Top rated</option></select>
          <span aria-hidden="true" style={{position:"absolute",right:10,pointerEvents:"none",fontSize:10,color:"#44403c"}}>▾</span></label></div>
      <div style={{padding:`4px ${s.px}px 4px`,display:"flex",columnGap:10,alignItems:"center"}}>{/* Distance slider (owner request): moves freely from 1 to 50 km, all on one line. */}
        <label htmlFor="browse-radius" style={{fontSize:13,fontWeight:600,whiteSpace:"nowrap",minWidth:bp.mobile?84:92}}>Within {radius} km</label>
        <input id="browse-radius" type="range" min={1} max={RADIUS_MAX} step={1} value={radius} onChange={e=>setRadius(Number(e.target.value))} aria-valuetext={`${radius} km`}
          style={{flex:"1 1 auto",minWidth:0,height:44,margin:0,accentColor:t.pri,cursor:"pointer",background:"transparent",display:"block"}}/>
</div>
      <div style={{...s.sec,marginTop:8}}>
        {sellersLoading&&<div style={s.grid}>{[0,1,2,3].map(i=><SellerCardSkeleton key={i}/>)}</div>}
        {!sellersLoading&&sellersError&&<div role="alert" style={{textAlign:"center",padding:list.length?"0 16px 16px":40,color:t.mut}}><div style={{fontWeight:600,color:t.txt}}>Couldn't load bakers. Check your connection.</div><button type="button" onClick={loadSellers} style={{...s.btnOutline,marginTop:12}}>Try again</button></div>}
        {!sellersLoading&&!sellersError&&list.length===0&&<div style={{textAlign:"center",padding:40,color:t.mut}}><EmptyIcon/>{nextKm&&nextKm.km>radius?<><div style={{fontWeight:600}}>The nearest baker is {nextKm.dist} km away.</div>{nextKm.reach?<button onClick={()=>setRadius(nextKm.km)} style={{...s.btnS(true),minHeight:44,marginTop:12}}>Show within {nextKm.km} km</button>:<div style={{fontSize:13,marginTop:4}}>That's further than 50 km. Try a different suburb or be the first to sell!</div>}</>:<><div style={{fontWeight:600}}>No bakers found nearby</div><div style={{fontSize:13,marginTop:4}}>Try a different suburb or be the first to sell!</div></>}</div>}
        {!sellersLoading&&<div style={{...s.grid,gap:18}}>{list.map(x=><KitchenCard key={x.id} x={x} s={s} go={go}/>)}</div>}
        {!sellersLoading&&list.length>0&&list.length<=4&&(()=>{const next=nextKm&&nextKm.reach&&nextKm.km>radius?nextKm.km:null;return<div style={{textAlign:"center",padding:"18px 16px 4px",color:t.mut,fontSize:13,lineHeight:1.5}}>{next?<>That's everyone within {radius}km. <button onClick={()=>setRadius(next)} style={{background:"none",border:"none",color:t.acc,cursor:"pointer",fontSize:13,fontWeight:600,padding:"0 4px",minHeight:44}}>Try {next} km →</button></>:`That's everyone within ${radius}km of you.`}</div>;})()}
      </div>
    </>;
  };

// One kitchen on Browse (Luxe block 2): photo-led card. Badges are icons after the name; tapping one explains it.
const coverOf=x=>x.shop_image_url||x.menu.find(m=>m.image_url)?.image_url||null;
const CARD_SHADOW="0 1px 2px rgba(28,25,23,.06), 0 8px 24px rgba(28,25,23,.07)";
const KitchenCard=({x,s,go})=>{const tier=kitchenTier(x);const b=useKitchenBadges(x);const flag=x.cuisine&&CUISINES.find(c=>c.name===x.cuisine);
  return<div style={{background:t.card,borderRadius:18,overflow:"hidden",cursor:"pointer",boxShadow:CARD_SHADOW,...tierRing(tier)}} onClick={()=>go({type:"seller",id:x.id,data:x})}>
    <Cover src={coverOf(x)} emoji={x.avatar_emoji}/>
    <div style={{padding:"14px 16px 16px"}}>
      <h3 style={{margin:0,fontWeight:600,fontSize:19,lineHeight:1.3,fontFamily:DISPLAY,overflowWrap:"anywhere"}}><a href={`/shop/${encodeURIComponent(x.id)}`} onClick={e=>{if(e.metaKey||e.ctrlKey||e.shiftKey)e.stopPropagation();else e.preventDefault();}} style={{color:"inherit",textDecoration:"none"}}>{x.name}</a><span style={{whiteSpace:"nowrap"}}>{"\u2060"/* word joiner: icons wrap with the last word */}<span style={{marginLeft:4}}/><BadgeIcons b={b}/>{flag&&<span role="img" aria-label={flag.name} style={{fontSize:15,fontWeight:400,marginLeft:4,verticalAlign:"middle"}}>{flag.flag}</span>}</span></h3>
      <BadgeAbout b={b}/>
      <div style={{fontSize:13,color:"#57534e",marginTop:4}}>{[x.suburb,x.dist>0&&x.dist<999?`${x.dist} km`:null,x.reviewCount>0?`★ ${Number(x.rating).toFixed(1)} (${x.reviewCount})`:"No reviews yet"].filter(Boolean).join(" · ")}</div>
      <div style={{display:"flex",gap:6,marginTop:10,flexWrap:"wrap"}}>{x.orders_paused&&<span style={s.badge("#fef3c7","#92400e")}>Not taking orders</span>}{x.pickup&&<MethodPill kind="pickup" s={s}>Pickup</MethodPill>}{x.delivery&&<MethodPill kind="delivery" s={s}>Delivery</MethodPill>}</div>
    </div></div>;};
