import { useCallback, useEffect, useRef, useState } from "react";
import { ic, t } from "./theme.js";
import { foodIcon } from "./lib/food.js";

// Small shared components used by App and the screens (item 16).
export const I = ({ d, s = 20, c = "currentColor" }) => <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke={c} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d={d}/></svg>;
export const Stars=({r,interactive=false,onSelect=null})=>{
  if(interactive)return<span style={{fontSize:24,cursor:"pointer"}}>{[1,2,3,4,5].map(n=><span key={n} onClick={()=>onSelect&&onSelect(n)} style={{color:n<=r?"#f59e0b":"#d1d5db",marginRight:2}}>★</span>)}</span>;
  if(!r)return<span style={{color:t.mut,fontSize:13}}>No reviews yet</span>;
  return<span style={{color:"#f59e0b",fontSize:13}}>{"★".repeat(Math.round(r))}{"☆".repeat(5-Math.round(r))} <span style={{color:t.mut,fontWeight:500}}>{r}</span></span>;
};
export const GoogleIcon=()=><svg width="18" height="18" viewBox="0 0 24 24"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18A11.96 11.96 0 0 0 1 12c0 1.94.46 3.77 1.18 5.07l3.66-2.84z" fill="#FBBC05"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/></svg>;

// ─── Skeleton loading primitives ───────────────────────────────────────────
export const Sk=({w="100%",h=14,r=8,style={}})=><div style={{width:w,height:h,borderRadius:r,background:"linear-gradient(90deg,#ececec 25%,#f5f5f4 50%,#ececec 75%)",backgroundSize:"200% 100%",animation:"hbShimmer 1.4s ease-in-out infinite",...style}}/>;
export const SkStyle=()=><style>{`@keyframes hbShimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}.hb-noscroll{scrollbar-width:none;-ms-overflow-style:none}.hb-noscroll::-webkit-scrollbar{display:none}`}</style>;
export const SellerCardSkeleton=()=><div style={{background:t.card,borderRadius:t.r,boxShadow:t.sh,overflow:"hidden"}}><div style={{padding:16}}>
  <div style={{display:"flex",gap:12,alignItems:"center"}}><Sk w={52} h={52} r={14}/><div style={{flex:1}}><Sk w="60%" h={15}/><Sk w="40%" h={11} style={{marginTop:8}}/><Sk w="50%" h={11} style={{marginTop:6}}/></div></div>
  <div style={{display:"flex",gap:5,marginTop:12}}><Sk w={60} h={20} r={20}/><Sk w={64} h={20} r={20}/></div>
  <div style={{display:"flex",gap:4,marginTop:10}}><Sk w={40} h={40} r={8}/><Sk w={40} h={40} r={8}/><Sk w={40} h={40} r={8}/></div>
</div></div>;
export const OrderCardSkeleton=()=><div style={{background:t.card,borderRadius:t.r,boxShadow:t.sh,padding:16}}>
  <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10}}><div style={{display:"flex",gap:10,alignItems:"center"}}><Sk w={40} h={40} r={10}/><div><Sk w={100} h={13}/><Sk w={70} h={10} style={{marginTop:6}}/></div></div><Sk w={50} h={16}/></div>
  <Sk w="80%" h={11} style={{marginBottom:10}}/>
  <div style={{display:"flex",justifyContent:"space-between"}}><Sk w={70} h={20} r={20}/><Sk w={90} h={20} r={8}/></div>
</div>;

// Toast banner. Errors are red with a warning icon and announced to screen readers.
export function Toast({ toast, z }) {
  const err = toast.kind === "error";
  return <div role={err ? "alert" : "status"} style={{position:"fixed",bottom:"calc(88px + env(safe-area-inset-bottom, 0px))",left:"50%",transform:"translateX(-50%)",background:err?t.no:"#15803d",color:"#fff",padding:"10px 24px",borderRadius:24,fontSize:13,fontWeight:600,zIndex:z,maxWidth:"calc(100vw - 32px)",textAlign:"center",boxShadow:t.shLg}}>{err&&<span style={{display:"inline-block",verticalAlign:"-3px",marginRight:6}}><I d={ic.alert} s={16} c="currentColor"/></span>}{err?"":"✓ "}{toast.msg}</div>;
}

// Horizontally scrolling chip row with a soft right-edge fade while more chips are off-screen (Product, 18 Dec).
export function ChipRow({ children, pad = 0, style = {} }) {
  const ref = useRef(null);
  const [more, setMore] = useState(false);
  const check = useCallback(() => { const el = ref.current; if (el) setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 2); }, []);
  useEffect(() => {
    check();
    window.addEventListener("resize", check);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(check) : null;
    if (ro && ref.current) ro.observe(ref.current);
    return () => { window.removeEventListener("resize", check); ro?.disconnect(); };
  }, [check, children]);
  return <div style={{ position: "relative", ...style }}>
    <div ref={ref} onScroll={check} className="hb-noscroll" style={{ padding: `0 ${pad}px`, display: "flex", gap: 6, overflowX: "auto" }}>{children}</div>
    {more && <div aria-hidden="true" data-testid="chip-fade" style={{ position: "absolute", top: 0, right: 0, bottom: 0, width: 24, pointerEvents: "none", background: `linear-gradient(to right, rgba(250,247,242,0), ${t.bg})` }}/>}
  </div>;
}

// Allergens as one plain line: "Contains: gluten, eggs, dairy" (food-safety info: always visible, read in full by screen readers).
// An item with none listed says so: a blank would read as "allergen free" (Product P1, 22 Dec).
export const Contains = ({ list, style = {} }) => <p style={{ fontSize: 13, color: t.txt, lineHeight: 1.45, margin: 0, ...style }}>{list?.length > 0 ? <><strong>Contains:</strong> {list.map(a => a.toLowerCase()).join(", ")}</> : <><strong>Allergens:</strong> none listed. Ask the baker.</>}</p>;

// Pickup / Delivery pill: neutral, with a line icon instead of an emoji (Luxe look block 1).
export const MethodPill = ({ kind, children, s }) => <span style={s.pill}><I d={kind === "pickup" ? ic.bag : ic.truck} s={14} c="currentColor"/>{children}</span>;

// Food icon for a stored emoji. Decorative by default (the item or shop name sits next to it).
export const Food = ({ e, size = "62%", alt = "", lazy = false }) => <img src={foodIcon(e)} width={64} height={64} alt={alt} loading={lazy ? "lazy" : undefined} decoding="async" style={{ width: size, height: size, display: "block" }}/>;

// Photo or warm placeholder tile with the food icon (Luxe block 2). Decorative: alt="".
export const Cover=({src,emoji,ratio="16 / 9",height,radius=0,iconSize=56})=><div style={{position:"relative",width:"100%",aspectRatio:height?undefined:ratio,height,background:"#f3e8d6",borderRadius:radius,overflow:"hidden",display:"flex",alignItems:"center",justifyContent:"center"}}>
  {src?<img src={src} alt="" width={640} height={360} loading="lazy" decoding="async" style={{position:"absolute",inset:0,width:"100%",height:"100%",objectFit:"cover"}}/>:<Food e={emoji} size={iconSize}/>}</div>;

// Luxe Block 4: icon on the warm tile for empty, loading and confirmation screens. No `d` = the cake slice.
export const EmptyIcon=({d})=><div aria-hidden="true" style={{width:64,height:64,borderRadius:18,background:"#f3e8d6",display:"flex",alignItems:"center",justifyContent:"center",margin:"0 auto 10px",color:"#57534e"}}>{d?<I d={d} s={28}/>:<Food e="🍰"/>}</div>;
// Luxe Block 4: one status pill, sentence case. Ready reads "Out for delivery" on delivery orders.
const STATUS_LABEL={pending:"Pending",confirmed:"Confirmed",completed:"Completed",cancelled:"Cancelled",disputed:"Disputed"};
export const StatusPill=({o,s})=><span style={s.status(o.status)}>{o.status==="disputed"&&<I d={ic.alert} s={13}/>}{o.status==="ready"?(o.method==="delivery"?"Out for delivery":"Ready"):(STATUS_LABEL[o.status]||o.status)}</span>;
