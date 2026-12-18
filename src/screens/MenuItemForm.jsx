import { useContext, useRef, useState } from "react";
import { AppCtx } from "../appContext.js";
import { supabase } from "../supabaseClient";
import { ALLERGENS, CATS, EMOJIS, ic, t } from "../theme.js";
import { I, Food } from "../ui.jsx";
import { UNSUPPORTED_PHOTO, cleanPhoto, storagePath } from "../lib/images.js";
import { foodLabel } from "../lib/food.js";

export const MenuItemForm=({mf,setMf,s:_s})=>{const {session,showError}=useContext(AppCtx);
    const photoRef=useRef(null);
    const[uploadingItemPhoto,setUploadingItemPhoto]=useState(false);
    const handleItemPhoto=async(e)=>{
      const file=e.target.files?.[0];if(!file)return;
      if(file.size>5*1024*1024){showError("Image must be under 5MB");return;}
      setUploadingItemPhoto(true);
      // Security U-1/U-4: re-encode (drops EXIF/GPS); extension from the new type.
      let clean;try{clean=await cleanPhoto(file);}catch(err){showError(err.message||UNSUPPORTED_PHOTO);setUploadingItemPhoto(false);if(photoRef.current)photoRef.current.value="";return;}
      const path=`${session.user.id}/${Date.now()}.${clean.ext}`;
      const{error}=await supabase.storage.from("menu-images").upload(path,clean.blob,{contentType:clean.type});
      if(error){showError("Upload failed");setUploadingItemPhoto(false);return;}
      const{data:urlData}=supabase.storage.from("menu-images").getPublicUrl(path);
      // Security U-3: a photo replaced before saving is removed, not left public.
      const prev=storagePath(mf.image_url,"menu-images");if(prev&&prev.startsWith(`${session.user.id}/`))supabase.storage.from("menu-images").remove([prev]);
      if(urlData?.publicUrl)setMf(p=>({...p,image_url:urlData.publicUrl}));
      setUploadingItemPhoto(false);
      if(photoRef.current)photoRef.current.value="";
    };
    return<>
    <div style={{marginBottom:12}}><label style={{fontSize:13,fontWeight:600,display:"block",marginBottom:4}}>Item name *</label><input style={_s.inp} placeholder="e.g. Lemon Drizzle Cake" value={mf.name} onChange={e=>setMf(p=>({...p,name:e.target.value}))}/></div>
    <div style={{display:"flex",gap:8,marginBottom:12}}><div style={{flex:1}}><label style={{fontSize:13,fontWeight:600,display:"block",marginBottom:4}} htmlFor="item-cat">Category</label><select id="item-cat" style={_s.sel} aria-describedby="item-cat-hint" value={mf.cat} onChange={e=>setMf(p=>({...p,cat:e.target.value}))}>{CATS.map(c=><option key={c}>{c}</option>)}</select><div id="item-cat-hint" style={{fontSize:12,color:t.mut,marginTop:4,lineHeight:1.4}}>Only list foods that keep at room temperature (no refrigeration needed).</div></div><div style={{width:100}}><label style={{fontSize:13,fontWeight:600,display:"block",marginBottom:4}}>Price *</label><input style={_s.inp} type="number" step="0.50" placeholder="$" value={mf.price} onChange={e=>setMf(p=>({...p,price:e.target.value}))}/></div></div>
    <div style={{marginBottom:12}}><label style={{fontSize:13,fontWeight:600,display:"block",marginBottom:4}}>Description</label><input style={_s.inp} placeholder="e.g. Rich & fudgy" value={mf.desc} onChange={e=>setMf(p=>({...p,desc:e.target.value}))}/></div>
    <div style={{marginBottom:12}}><label style={{fontSize:13,fontWeight:600,display:"block",marginBottom:4}}>Emoji</label><div style={{display:"flex",gap:6,flexWrap:"wrap"}}>{EMOJIS.map(e=><button key={e} type="button" aria-label={foodLabel(e)} aria-pressed={mf.emoji===e} onClick={()=>setMf(p=>({...p,emoji:e}))} style={{width:44,height:44,padding:0,borderRadius:10,border:mf.emoji===e?`2px solid ${t.pri}`:`1.5px solid ${t.bdr}`,background:mf.emoji===e?t.priL:t.card,fontSize:20,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center"}}><Food e={e} size={28}/></button>)}</div></div>
    <div style={{marginBottom:12}}><label style={{fontSize:13,fontWeight:600,display:"block",marginBottom:4}}>Photo <span style={{fontWeight:400,color:t.mut}}>(optional)</span></label>
      {mf.image_url
        ? <div style={{position:"relative",height:140,borderRadius:t.rs,overflow:"hidden",background:t.bg}}>
            <img src={mf.image_url} alt="" style={{width:"100%",height:"100%",objectFit:"cover"}}/>
            <button onClick={()=>setMf(p=>({...p,image_url:null}))} aria-label="Remove photo" style={{position:"absolute",top:8,right:8,width:28,height:28,borderRadius:14,background:"rgba(0,0,0,0.6)",border:"none",cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center"}}><I d={ic.x} s={14} c="#fff"/></button>
          </div>
        : <div onClick={()=>photoRef.current?.click()} style={{height:80,border:`2px dashed ${t.bdr}`,borderRadius:t.rs,display:"flex",alignItems:"center",justifyContent:"center",color:t.mut,cursor:"pointer",gap:6}}>{uploadingItemPhoto?<span style={{fontSize:13,color:t.pri,fontWeight:600}}>Uploading...</span>:<><I d={ic.cam} s={18}/><span style={{fontSize:13}}>Tap to upload</span></>}</div>}
      <input ref={photoRef} type="file" accept="image/*" style={{display:"none"}} onChange={handleItemPhoto}/>
      <div style={{fontSize:11,color:t.mut,marginTop:4}}>No photo? We'll show your chosen emoji instead.</div>
    </div>
    <div style={{marginBottom:12}}><label style={{fontSize:13,fontWeight:600,display:"block",marginBottom:6}}>Allergens</label><div style={{display:"flex",gap:6,flexWrap:"wrap"}}>{ALLERGENS.map(a=>{const on=mf.allergens.includes(a);return<button key={a} onClick={()=>setMf(p=>({...p,allergens:on?p.allergens.filter(x=>x!==a):[...p.allergens,a]}))} style={{padding:"5px 12px",borderRadius:20,fontSize:12,fontWeight:500,border:"none",cursor:"pointer",background:on?"#fef3c7":t.bg,color:on?"#92400e":t.mut}}>{on?"⚠ ":""}{a}</button>;})}</div></div>
  </>;
  };
