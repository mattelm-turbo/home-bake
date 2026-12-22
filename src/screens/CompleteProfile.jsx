import { useContext, useState } from "react";
import { AppCtx } from "../appContext.js";
import { supabase } from "../supabaseClient";
import { t } from "../theme.js";
import { SuburbPicker } from "./SuburbPicker.jsx";
import { AddressPicker } from "./AddressPicker.jsx";
import { parseStreetLine, placesAvailable, streetLine } from "../lib/places.js";
import { loadSuburbs, matchSuburb, suburbLabel } from "../lib/suburbs.js";
import { Toast } from "../ui.jsx";

export const CompleteProfile=()=>{const {suburbCoords,handleLogout,loadProfile,profile,s,session,showToast,toast}=useContext(AppCtx);
    const meta=session.user.user_metadata||{};const fn=meta.full_name||meta.name||"";
    const[cpF,setCpF]=useState(profile?.first_name||meta.first_name||fn.split(" ")[0]||"");
    const[cpL,setCpL]=useState(profile?.last_name||meta.last_name||fn.split(" ").slice(1).join(" ")||"");
    const[cpPh,setCpPh]=useState(profile?.phone||"");const[cpAd,setCpAd]=useState(()=>{const x=parseStreetLine(profile?.address);return x?streetLine(x):"";});const[cpAdInit]=useState(profile?.address||"");
    const[cpSb,setCpSb]=useState(profile?.suburb||"");const[cpSbText,setCpSbText]=useState(profile?.suburb||"");const[cpSbInit,setCpSbInit]=useState(()=>profile?.suburb?`${profile.suburb}, ${profile?.state||"WA"}`:"");const[cpSt,setCpSt]=useState(profile?.state||"WA");
    const[cpPc,setCpPc]=useState(profile?.postcode||"");const[cpSaving,setCpSaving]=useState(false);const[cpErr,setCpErr]=useState("");
    // The suburb must be picked from the list; editing the text after a pick clears it (Product, 16 Dec).
    // Postcode is free text (the suburb list has no postcodes), so it's only checked as 4 digits.
    // Owner, 16 Dec: the street address (and so the postcode) is optional here; it's asked for at checkout.
    const pcOk=!cpPc.trim()||/^\d{4}$/.test(cpPc.trim());const sbNeedsPick=!cpSb&&cpSbText.trim().length>0;
    const ok=cpF&&cpL&&cpPh&&cpSb&&pcOk;
    const onAddress=async p=>{setCpAd(streetLine(p));if(p.postcode)setCpPc(p.postcode);let m=null;try{m=matchSuburb(await loadSuburbs(),p.suburb,p.state);}catch{m=null;}
      if(m){setCpSb(m.name);setCpSt(m.state);setCpSbText(m.name);setCpSbInit(suburbLabel(m));}};
    return<div style={{...s.page,display:"flex",alignItems:"center",justifyContent:"center",padding:20}}><div style={{width:"100%",maxWidth:480}}>
      <div style={{textAlign:"center",marginBottom:24}}><picture><source type="image/webp" srcSet="/logo/logo-full-soft.webp"/><img src="/logo/logo-full-soft.png" alt="HomeBaked" width={419} height={373} style={{display:"block",maxWidth:180,height:"auto",margin:"0 auto 12px"}}/></picture><div style={{fontSize:22,fontWeight:800}}>Welcome{cpF?`, ${cpF}`:""}!</div><div style={{fontSize:14,color:t.mut,marginTop:4}}>Just a few more details</div></div>
      <div style={{...s.card,padding:24}}>
        <div style={{display:"flex",gap:8,marginBottom:12}}><div style={{flex:1}}><label htmlFor="cp-first" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>First name *</label><input id="cp-first" style={s.inp} autoComplete="given-name" value={cpF} onChange={e=>setCpF(e.target.value)}/></div><div style={{flex:1}}><label htmlFor="cp-last" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Last name *</label><input id="cp-last" style={s.inp} autoComplete="family-name" value={cpL} onChange={e=>setCpL(e.target.value)}/></div></div>
        <div style={{marginBottom:12}}><label htmlFor="cp-email" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Email</label><input id="cp-email" style={{...s.inp,background:t.bg,color:t.mut}} value={session.user.email} disabled/></div>
        <div style={{marginBottom:12}}><label htmlFor="cp-phone" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Phone *</label><input id="cp-phone" style={s.inp} type="tel" autoComplete="tel" placeholder="0412 345 678" value={cpPh} onChange={e=>setCpPh(e.target.value)}/></div>
        <div style={{marginBottom:12}}>{placesAvailable()?<AddressPicker label="Street address (optional)" initial={cpAdInit} onPick={onAddress} onEdit={()=>setCpAd("")} inputStyle={{...s.inp,minHeight:44}}/>
          :<><label htmlFor="cp-addr" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Street address (optional)</label><input id="cp-addr" style={s.inp} placeholder="12 Baker St" value={cpAd} onChange={e=>setCpAd(e.target.value)}/></>}</div>
        <div style={{display:"flex",gap:8,marginBottom:16}}><div style={{flex:1}}><SuburbPicker label="Suburb *" placeholder="Start typing, e.g. Subiaco" initial={cpSbInit} onPick={x=>{setCpSb(x.name);setCpSt(x.state);setCpSbText(x.name);}} onEdit={v=>{setCpSbText(v);setCpSb("");}} describedBy="cp-sb-hint" inputStyle={{...s.inp,minHeight:44}}/>
          <div id="cp-sb-hint" style={{fontSize:12,color:t.mut,marginTop:sbNeedsPick?6:0}}>{sbNeedsPick?"Pick your suburb from the list":""}</div></div><div style={{flex:1}}><label htmlFor="cp-pc" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Postcode</label><input id="cp-pc" style={s.inp} placeholder="6008" inputMode="numeric" maxLength={4} aria-describedby="cp-pc-hint" value={cpPc} onChange={e=>setCpPc(e.target.value.replace(/\D/g,"").slice(0,4))}/>
          <div id="cp-pc-hint" style={{fontSize:12,color:t.mut,marginTop:cpPc&&!pcOk?6:0}}>{cpPc&&!pcOk?"Postcode must be 4 digits":""}</div></div></div>
        {cpErr&&<div style={{padding:"10px 14px",background:"#fef2f2",borderRadius:t.rs,color:"#b91c1c",fontSize:13,marginBottom:12}}>{cpErr}</div>}
        <button style={{...s.btn(true),minHeight:44,opacity:(ok&&!cpSaving)?1:0.5}} disabled={!ok||cpSaving} onClick={async()=>{setCpSaving(true);
          const coords=await suburbCoords(cpSb,cpSt);
          const{error}=await supabase.from("profiles").update({name:`${cpF} ${cpL}`,first_name:cpF,last_name:cpL,phone:cpPh,address:cpAd.trim()?`${cpAd.trim()}, ${cpSb} ${cpSt}${cpPc.trim()?` ${cpPc.trim()}`:""}`:"",suburb:cpSb,state:cpSt,postcode:cpPc.trim(),handle:"@"+cpF.toLowerCase().replace(/[^a-z0-9]/g,""),lat:coords?.lat||null,lng:coords?.lng||null}).eq("id",session.user.id);
          if(error){setCpErr("Something went wrong.");setCpSaving(false);return;}await loadProfile(session.user.id);setCpSaving(false);showToast("Profile complete!");}}>{cpSaving?"Saving...":"Continue"}</button>
      </div>
      <button style={{background:"none",border:"none",color:t.mut,cursor:"pointer",fontSize:13,display:"block",margin:"12px auto 0",minHeight:44,padding:"0 12px"}} onClick={handleLogout}>Sign out</button>
    </div>{toast&&<Toast toast={toast} z={200}/>}</div>;
  };
