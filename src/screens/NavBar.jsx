import { useContext } from "react";
import { AppCtx } from "../appContext.js";
import { ic, t } from "../theme.js";
import { I } from "../ui.jsx";

export const NavIcon=({x,size})=>{const {tab,view}=useContext(AppCtx);const active=tab===x.id&&!view;return<img src={x.img} alt="" style={{width:size,height:size,objectFit:"contain",opacity:active?1:0.5}} onError={e=>{e.target.style.display="none";}}/>;};

export const NavBar=()=>{const {bp,handleLogout,handleNavClick,navItems,s,session,setShowAuth,tab,view}=useContext(AppCtx);
    if(bp.mobile)return<nav aria-label="Main" style={s.nav}>{navItems.map(x=><button key={x.id} aria-current={tab===x.id&&!view?"page":undefined} style={s.navB(tab===x.id&&!view)} onClick={()=>handleNavClick(x.id)}><NavIcon x={x} size={26}/><span>{x.label}</span></button>)}</nav>;
    return<nav aria-label="Main" style={s.nav}><div style={{display:"flex",alignItems:"center",gap:10,marginRight:16}}><picture><source type="image/webp" srcSet="/logo/logo-hb-soft-2x.webp 2x, /logo/logo-hb-soft-3x.webp 3x"/><img src="/logo/logo-hb-soft-2x.png" srcSet="/logo/logo-hb-soft-2x.png 2x, /logo/logo-hb-soft-3x.png 3x" width={42} height={30} alt="" style={{display:"block",width:42,height:30}}/></picture><span style={{fontSize:20,fontWeight:800}}><span style={{color:t.pri}}>Home</span>Baked</span></div>
      <div style={{flex:1,display:"flex",gap:4}}>{navItems.map(x=><button key={x.id} aria-current={tab===x.id&&!view?"page":undefined} style={s.navB(tab===x.id&&!view)} onClick={()=>handleNavClick(x.id)}><NavIcon x={x} size={22}/>{x.label}</button>)}</div>
      {session?<button onClick={handleLogout} style={{...s.btnS(false),display:"flex",alignItems:"center",gap:6,color:t.mut}}><I d={ic.logout} s={16}/> Sign out</button>:<button onClick={()=>setShowAuth(true)} style={{...s.btnO()}}>Sign in</button>}
    </nav>;
  };
