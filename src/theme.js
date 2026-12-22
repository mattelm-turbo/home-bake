import { useState, useEffect } from "react";

// Shared constants, styles and hooks used by App and the screens (item 16).
export const ic = {
  home:"M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",search:"M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.35-4.35",
  user:"M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
  cart:"M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6",
  back:"M19 12H5M12 19l-7-7 7-7",store:"M3 9l1-4h16l1 4M3 9v11h18V9M9 21V9M15 21V9",
  cam:"M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  loc:"M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0zM12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  zap:"M13 2L3 14h9l-1 10 10-12h-9l1-10z",shield:"M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z",
  trash:"M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2",
  edit:"M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z",
  logout:"M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
  x:"M18 6L6 18M6 6l12 12",
  chev:"M6 9l6 6 6-6",
  check:"M20 6L9 17l-5-5",
  bag:"M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4zM3 6h18M16 10a4 4 0 0 1-8 0",
  truck:"M1 3h15v13H1zM16 8h4l3 3v5h-7zM5.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM18.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  alert:"M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 8v4M12 16h.01",
  clock:"M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2",
  msg:"M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
  news:"M4 4h13v16H6a2 2 0 0 1-2-2zM17 8h3v10a2 2 0 0 1-2 2M8 8h5M8 12h5M8 16h5",
  thumbDown:"M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zM17 2h3a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-3",
  xCircle:"M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM15 9l-6 6M9 9l6 6",
  help:"M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01",
  broken:"M3 7h18v13H3zM3 7l3-4h12l3 4M10 7l2 5-3 3 3 5",
  cog:"M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z",
};

export const SIGNUPS_ENABLED = true;
export const CATS = ["Cakes","Biscuits","Preserves","Slices","Pastries","Sweets"];
export const EMOJIS = ["🍰","🧁","🍪","🫙","🍫","🥐","🍓","🍋","🍊","🎂","🍯","🥜"];
export const ALLERGENS = ["Gluten","Eggs","Dairy","Tree Nuts","Peanuts","Soy","Sesame"];

export const CUISINES = [
  {name:"Australian",flag:"🇦🇺"},{name:"Italian",flag:"🇮🇹"},{name:"French",flag:"🇫🇷"},
  {name:"Greek",flag:"🇬🇷"},{name:"Turkish",flag:"🇹🇷"},{name:"Lebanese",flag:"🇱🇧"},
  {name:"Indian",flag:"🇮🇳"},{name:"Chinese",flag:"🇨🇳"},{name:"Japanese",flag:"🇯🇵"},
  {name:"Korean",flag:"🇰🇷"},{name:"Thai",flag:"🇹🇭"},{name:"Vietnamese",flag:"🇻🇳"},
  {name:"Malaysian",flag:"🇲🇾"},{name:"Indonesian",flag:"🇮🇩"},{name:"Filipino",flag:"🇵🇭"},
  {name:"Mexican",flag:"🇲🇽"},{name:"American",flag:"🇺🇸"},{name:"British",flag:"🇬🇧"},
  {name:"German",flag:"🇩🇪"},{name:"Polish",flag:"🇵🇱"},{name:"Dutch",flag:"🇳🇱"},
  {name:"Portuguese",flag:"🇵🇹"},{name:"Spanish",flag:"🇪🇸"},{name:"Croatian",flag:"🇭🇷"},
  {name:"Serbian",flag:"🇷🇸"},{name:"South African",flag:"🇿🇦"},{name:"Mauritian",flag:"🇲🇺"},
  {name:"Sri Lankan",flag:"🇱🇰"},{name:"Pakistani",flag:"🇵🇰"},{name:"Bangladeshi",flag:"🇧🇩"},
  {name:"Persian",flag:"🇮🇷"},{name:"Egyptian",flag:"🇪🇬"},{name:"Moroccan",flag:"🇲🇦"},
  {name:"Ethiopian",flag:"🇪🇹"},{name:"Samoan",flag:"🇼🇸"},{name:"Tongan",flag:"🇹🇴"},
  {name:"Fijian",flag:"🇫🇯"},{name:"New Zealand",flag:"🇳🇿"},{name:"Other",flag:"🏳️"},
];

export function getDistance(lat1,lng1,lat2,lng2){const R=6371,dLat=(lat2-lat1)*Math.PI/180,dLng=(lng2-lng1)*Math.PI/180;const a=Math.sin(dLat/2)**2+Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLng/2)**2;return R*2*Math.atan2(Math.sqrt(a),Math.sqrt(1-a));}

export function useBreakpoint(){const[w,setW]=useState(typeof window!=="undefined"?window.innerWidth:400);useEffect(()=>{const h=()=>setW(window.innerWidth);window.addEventListener("resize",h);return()=>window.removeEventListener("resize",h);},[]);return{mobile:w<640,tablet:w>=640&&w<1024,desktop:w>=1024};}

// Completed orders shown per page on the account Overview.
export const COMPLETED_PAGE_SIZE=10;
// Type scale and display face (Luxe look block 1).
export const fs={xl:28,lg:22,md:18,base:15,sm:13,xs:12};
export const DISPLAY="'Playfair Display',Georgia,serif";
export const t={bg:"#faf7f2",card:"#fff",pri:"#c2410c",priL:"#fed7aa",acc:"#c2410c",txt:"#1c1917",mut:"#736c67",lit:"#a8a29e",bdr:"#e7e5e4",ok:"#16a34a",okBg:"#dcfce7",no:"#dc2626",r:"14px",rs:"10px",sh:"0 1px 3px rgba(0,0,0,0.06)",shLg:"0 4px 16px rgba(0,0,0,0.08)"};
export const mkCss=bp=>{const mob=bp.mobile,px=mob?16:bp.tablet?24:32;return{
  page:{fontFamily:"'Inter',-apple-system,sans-serif",background:t.bg,minHeight:"100vh",color:t.txt,paddingBottom:mob?"calc(92px + env(safe-area-inset-bottom, 0px))":24},
  shell:{maxWidth:bp.desktop?1200:bp.tablet?768:"100%",margin:"0 auto",padding:mob?0:"0 16px"},
  nav:mob?{position:"fixed",bottom:0,left:0,right:0,background:t.card,borderTop:`1px solid ${t.bdr}`,display:"flex",zIndex:100,padding:"6px 0 env(safe-area-inset-bottom,8px)"}:{position:"sticky",top:0,background:"rgba(250,247,242,0.95)",backdropFilter:"blur(12px)",borderBottom:`1px solid ${t.bdr}`,display:"flex",alignItems:"center",gap:8,padding:"12px 32px",zIndex:100,marginBottom:16},
  navB:a=>mob?{flex:1,display:"flex",flexDirection:"column",alignItems:"center",gap:2,padding:"6px 0",border:"none",background:"none",color:a?t.pri:"#57534e",fontSize:10,fontWeight:a?600:400,cursor:"pointer"}:{display:"flex",alignItems:"center",gap:6,padding:"8px 16px",borderRadius:t.rs,border:"none",background:a?t.priL:"transparent",color:a?"#9a3412":"#57534e",fontSize:14,fontWeight:a?600:500,cursor:"pointer"},
  hdr:{padding:`16px ${px}px`,display:"flex",alignItems:"center",gap:12},hdrT:{fontSize:mob?fs.lg:fs.xl,fontWeight:600,fontFamily:DISPLAY,fontVariantNumeric:"lining-nums tabular-nums",flex:1},
  bck:{background:"none",border:"none",cursor:"pointer",color:t.txt,padding:0,minWidth:44,minHeight:44,margin:"-10px 0 -10px -10px",display:"inline-flex",alignItems:"center",justifyContent:"center",flexShrink:0},sec:{padding:`0 ${px}px`},
  grid:{display:"grid",gridTemplateColumns:bp.desktop?"1fr 1fr":bp.tablet?"1fr 1fr":"1fr",gap:12},
  menuGrid:{display:"grid",gridTemplateColumns:bp.desktop?"1fr 1fr 1fr":bp.tablet?"1fr 1fr":"1fr",gap:12},
  // Luxe Block 4: shared styles so screens stop setting their own colours and fonts.
  card:{background:t.card,borderRadius:18,boxShadow:"0 1px 2px rgba(28,25,23,.06), 0 8px 24px rgba(28,25,23,.07)",overflow:"hidden"},
  panel:{background:t.card,borderRadius:18,boxShadow:"0 1px 2px rgba(28,25,23,.06), 0 8px 24px rgba(28,25,23,.07)",padding:16,marginBottom:14},
  title:{fontFamily:DISPLAY,fontWeight:600,fontSize:20,lineHeight:1.3,color:"#1c1917",margin:0,fontVariantNumeric:"lining-nums tabular-nums"},
  help:{fontSize:13,lineHeight:1.5,color:"#57534e"},
  stat:{fontFamily:DISPLAY,fontWeight:600,fontSize:26,lineHeight:1.2,color:"#1c1917",fontVariantNumeric:"lining-nums tabular-nums"},
  price:{fontWeight:600,fontSize:16,color:t.pri,whiteSpace:"nowrap"},
  // One status pill shape (sentence case). kind: pending | confirmed | ready | completed | cancelled | disputed | due | neutral
  status:kind=>{const c={pending:["#fef3c7","#92400e"],due:["#fef3c7","#92400e"],confirmed:["#dbeafe","#1e40af"],ready:["#ede9fe","#5b21b6"],completed:["#dcfce7","#166534"],cancelled:["#f5f5f4","#57534e"],disputed:["#fef2f2","#b91c1c"],neutral:["#f5f5f4","#44403c"]}[kind]||["#f5f5f4","#44403c"];return{display:"inline-flex",alignItems:"center",gap:4,padding:"4px 10px",borderRadius:999,fontSize:12,fontWeight:600,lineHeight:1.3,whiteSpace:"nowrap",background:c[0],color:c[1]};},
  btnPrimary:{minHeight:44,padding:"10px 16px",borderRadius:t.rs,border:"none",background:t.pri,color:"#fff",fontWeight:600,fontSize:13,cursor:"pointer",display:"inline-flex",alignItems:"center",justifyContent:"center",gap:6},
  btnOutline:{minHeight:44,padding:"10px 16px",borderRadius:t.rs,border:`1.5px solid ${t.pri}`,background:"transparent",color:t.pri,fontWeight:600,fontSize:13,cursor:"pointer",display:"inline-flex",alignItems:"center",justifyContent:"center",gap:6,textDecoration:"none"},
  btnDanger:{minHeight:44,padding:"10px 16px",borderRadius:t.rs,border:"1.5px solid #b91c1c",background:"transparent",color:"#b91c1c",fontWeight:600,fontSize:13,cursor:"pointer",display:"inline-flex",alignItems:"center",justifyContent:"center",gap:6},
  badge:(bg,fg)=>({display:"inline-flex",alignItems:"center",gap:4,padding:"3px 10px",borderRadius:20,fontSize:11,fontWeight:600,background:bg,color:fg}),
  btn:p=>({minHeight:44,padding:mob?"12px 24px":"14px 28px",borderRadius:t.rs,border:"none",background:p?t.pri:t.card,color:p?"#fff":t.txt,fontWeight:600,fontSize:14,cursor:"pointer",boxShadow:p?"none":`inset 0 0 0 1.5px ${t.bdr}`,width:"100%"}),
  // Outlined button (Product look quick wins, 18 Dec): one solid button per screen; secondary actions use this.
  btnO:()=>({padding:"8px 14px",minHeight:44,borderRadius:t.rs,border:`1.5px solid ${t.pri}`,background:"transparent",color:t.pri,fontWeight:600,fontSize:12,cursor:"pointer"}),
  // Chips (categories, sort, menu): neutral when off, near-black when on; orange is for actions and prices.
  chip:on=>({padding:"8px 14px",minHeight:44,borderRadius:t.rs,border:`1px solid ${on?"#1c1917":"#e7e5e4"}`,background:on?"#1c1917":"#fff",color:on?"#faf7f2":"#44403c",fontWeight:600,fontSize:fs.xs,cursor:"pointer",whiteSpace:"nowrap",flexShrink:0}),
  // Pickup/Delivery pills: neutral.
  pill:{display:"inline-flex",alignItems:"center",gap:5,whiteSpace:"nowrap",padding:"3px 10px",borderRadius:20,fontSize:11,fontWeight:600,background:"#f5f5f4",color:"#44403c"},
  btnS:p=>({padding:"8px 14px",minHeight:44,borderRadius:t.rs,border:"none",background:p?t.pri:"transparent",color:p?"#fff":t.acc,fontWeight:600,fontSize:12,cursor:"pointer",boxShadow:p?"none":`inset 0 0 0 1.5px ${t.bdr}`}),
  inp:{width:"100%",padding:"12px 14px",borderRadius:t.rs,border:`1.5px solid ${t.bdr}`,fontSize:14,background:t.card,outline:"none",boxSizing:"border-box",fontFamily:"inherit"},
  ta:{width:"100%",padding:"12px 14px",borderRadius:t.rs,border:`1.5px solid ${t.bdr}`,fontSize:14,background:t.card,outline:"none",boxSizing:"border-box",fontFamily:"inherit",minHeight:70,resize:"vertical"},
  sel:{width:"100%",padding:"12px 14px",borderRadius:t.rs,border:`1.5px solid ${t.bdr}`,fontSize:14,background:t.card,outline:"none",boxSizing:"border-box",fontFamily:"inherit"},
  tag:{display:"inline-block",padding:"2px 8px",borderRadius:6,fontSize:11,background:"#fef3c7",color:"#92400e",marginRight:4,marginBottom:4},
  tip:{padding:"12px 14px",borderRadius:t.rs,fontSize:12,lineHeight:1.5},px,mob};};

