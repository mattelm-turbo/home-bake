import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { createOrders, sendOrderEmails } from "./lib/orders.js";
import { PUBLIC_PROFILE_COLUMNS, loadMyProfile } from "./lib/profiles.js";
import { AppCtx } from "./appContext.js";
import { supabase } from "./supabaseClient";
import { getDistance, ic, mkCss, t, useBreakpoint } from "./theme.js";
import { GoogleIcon, I, SkStyle, Toast } from "./ui.jsx";
import { Account } from "./screens/Account.jsx";
import { Browse } from "./screens/Browse.jsx";
import { Cart } from "./screens/Cart.jsx";
import { CompleteProfile } from "./screens/CompleteProfile.jsx";
import { NavBar } from "./screens/NavBar.jsx";
import { Sell } from "./screens/Sell.jsx";
import { SellerPage } from "./screens/SellerPage.jsx";
// Admin Dashboard: its own chunk, fetched only when an admin opens it (Security R11).
const Admin = lazy(() => import("./screens/Admin.jsx"));

// ━━━ APP ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Google sign-in leaves the page and comes back, so the tab to return to is kept in
// sessionStorage for one trip (item 15). Storage can be blocked; then we fall back to Browse.
const OAUTH_RETURN_KEY="hb.authReturnTo";
function saveOAuthReturn(tab){try{sessionStorage.setItem(OAUTH_RETURN_KEY,tab);}catch{/* storage blocked */}}
function readOAuthReturn(){try{const v=sessionStorage.getItem(OAUTH_RETURN_KEY);sessionStorage.removeItem(OAUTH_RETURN_KEY);return v;}catch{return null;}}
// Read once per page load (after the Google redirect), then cleared.
const OAUTH_RETURN_ON_LOAD=readOAuthReturn();

const EMPTY_SELL_FORM={name:"",suburb:"",state:"WA",bio:"",delivery:true,pickup:true};

export default function App(){
  const bp=useBreakpoint();const s=mkCss(bp);
  const[session,setSession]=useState(null);
  const[showAuth,setShowAuth]=useState(false);
  const[authScreen,setAuthScreen]=useState("login");
  const[authEmail,setAuthEmail]=useState("");
  const[authPass,setAuthPass]=useState("");
  const[authFirst,setAuthFirst]=useState("");
  const[authLast,setAuthLast]=useState("");
  const[authPhone,setAuthPhone]=useState("");
  const[authAddress,setAuthAddress]=useState("");
  const[authSuburb,setAuthSuburb]=useState("");
  const[authState,setAuthState]=useState("WA");
  const[authPostcode,setAuthPostcode]=useState("");
  const[authErr,setAuthErr]=useState("");
  const[authLoading,setAuthLoading]=useState(false);
  const[initialLoading,setInitialLoading]=useState(true);
  const[chosenSuburb,setChosenSuburb]=useState(null);
  const[addressSearch,setAddressSearch]=useState("");
  const[placeSuggestions,setPlaceSuggestions]=useState([]);
  const[showDropdown,setShowDropdown]=useState(false);
  // Change location (owner, 15 Dec): opens the search bar with "Use current location" instead of
  // clearing the place, which left signed-in users with nothing to pick from.
  const[locOpen,setLocOpen]=useState(false);const locFrom=useRef(null);const[placeErr,setPlaceErr]=useState("");const searchRef=useRef(null);
  const[,setPlacesLoaded]=useState(false);
  const[tab,setTab]=useState("browse");
  const[view,setView]=useState(null);
  const[cart,setCart]=useState([]);
  const[catF,setCatF]=useState("All");
  const[sort,setSort]=useState("distance");
  const[radius,setRadius]=useState(25);// Browse slider stops: 5, 10, 25, 50 km
  const[profile,setProfile]=useState(null);
  const[profileIncomplete,setProfileIncomplete]=useState(false);
  const[sellers,setSellers]=useState([]);
  const[sellersLoading,setSellersLoading]=useState(true);
  const[order,setOrder]=useState(null);
  const[onboardStep,setOnboardStep]=useState(0);
  // Seller onboarding answers (step 1) live here, beside onboardStep, so leaving the Sell tab
  // during step 2 doesn't blank them before Go Live saves them.
  const[sellForm,setSellForm]=useState(EMPTY_SELL_FORM);
  // Whose session the onboarding state above belongs to; it is cleared when that changes (QA, 70f7ac1).
  const onboardingUidRef=useRef(null);
  const[toast,setToast]=useState(null);
  // Item 15: where to go after a sign-in the user started. A ref, because the auth
  // listener below is registered once and would otherwise see a stale value.
  const authReturnRef=useRef(OAUTH_RETURN_ON_LOAD);
  const showAuthRef=useRef(false);
  const[teapotMode,setTeapotMode]=useState(false);
  const[lightbox,setLightbox]=useState(null);
  const debounceRef=useRef(null);
  const checkoutKey=useRef(null);

  // Google Places
  useEffect(()=>{const key=import.meta.env.VITE_GOOGLE_PLACES_KEY;if(!key||document.getElementById("gp-script"))return;const sc=document.createElement("script");sc.id="gp-script";sc.src=`https://maps.googleapis.com/maps/api/js?key=${key}&libraries=places`;sc.async=true;sc.onload=()=>{const ck=()=>{if(window.google?.maps?.places)setPlacesLoaded(true);else setTimeout(ck,100);};ck();};document.head.appendChild(sc);},[]);

  // Auth
  useEffect(()=>{showAuthRef.current=showAuth;},[showAuth]);
  useEffect(()=>{
    supabase.auth.getSession().then(({data:{session:s}})=>{setSession(s);setInitialLoading(false);if(s&&window.location.hash==="#admin")setView({type:"admin"});});
    const{data:{subscription}}=supabase.auth.onAuthStateChange((event,s)=>{
      setSession(s);
      // Onboarding answers and step belong to one person: a sign-out or a different user starts clean,
      // so the next person on the device gets their own council gate and an empty form (QA, 70f7ac1).
      const uid=s?.user?.id??null;
      if(uid!==onboardingUidRef.current){onboardingUidRef.current=uid;setOnboardStep(0);setSellForm(EMPTY_SELL_FORM);}
      // Signed out from elsewhere (another tab, expired session): leave screens that need an account.
      if(!s){setTab("browse");setView(null);return;}
      // Hidden admin route: #admin opens Admin (it checks MFA and is_admin() itself).
      if(window.location.hash==="#admin")setView({type:"admin"});
      // Change tab only after a sign-in the user started: they tapped something that
      // needs an account (a return target is set), the sign-in modal is open, or Google
      // sign-in has just brought them back. Token refreshes and other events never move them.
      const userStarted=authReturnRef.current!==null||showAuthRef.current;
      if((event==="SIGNED_IN"||event==="INITIAL_SESSION")&&userStarted){
        setShowAuth(false);
        setTab(authReturnRef.current||"browse");setView(null);
        authReturnRef.current=null;
      }
    });
    return()=>subscription.unsubscribe();
  },[]);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- unchanged since before item 16; the linter only sees it now that this is a module-level component. Effects run after render, when the loaders exist.
  useEffect(()=>{if(session?.user){loadProfile(session.user.id);if(!chosenSuburb)setChosenSuburb({name:"Perth",lat:-31.9505,lng:115.8605,fullAddress:"Perth, WA"});}else{setProfile(null);}loadSellers();},[session]);

  // Reset scroll to top when switching tabs or opening/closing the seller page
  useEffect(()=>{window.scrollTo(0,0);},[tab,view]);

  // ─── DB Functions ─────────────────────────────────────────────────────────
  async function loadProfile(){const data=await loadMyProfile(supabase);if(data){setProfile(data);setProfileIncomplete(!data.phone||!data.address||!data.suburb||!data.first_name);}else{setProfile(null);setProfileIncomplete(false);}}
  async function loadSellers(){
    setSellersLoading(true);
    const{data}=await supabase.from("profiles").select(`${PUBLIC_PROFILE_COLUMNS}, menu_items(*), gallery_images(*)`).order("created_at",{ascending:false});
    if(!data){setSellersLoading(false);return;}
    // Batch 2, 3(d): a shop with a pending deletion request is hidden (and place_order refuses it).
    const sellers=data.filter(p=>!p.shop_hidden&&p.menu_items?.some(m=>m.active));
    // Fetch reviews separately to avoid RLS join issues
    const sellerIds=sellers.map(p=>p.id);
    const{data:revData}=sellerIds.length?await supabase.from("reviews").select("*").in("seller_id",sellerIds):{data:[]};
    const revs=revData||[];
    setSellers(sellers.map(p=>{
      const pRevs=revs.filter(r=>r.seller_id===p.id);
      const avg=pRevs.length?Math.round((pRevs.reduce((a,r)=>a+r.rating,0)/pRevs.length)*10)/10:null;
      return{...p,menu:p.menu_items.filter(m=>m.active),gallery:p.gallery_images||[],rating:avg,reviewCount:pRevs.length,reviewList:pRevs};
    }));
    setSellersLoading(false);
  }
  async function geocodeSuburb(suburb,state){
    if(!window.google?.maps)return null;
    try{
      const geocoder=new google.maps.Geocoder();
      const result=await new Promise((resolve,reject)=>{geocoder.geocode({address:`${suburb}, ${state}, Australia`},(results,status)=>{if(status==="OK"&&results[0])resolve(results[0]);else reject(status);});});
      return{lat:result.geometry.location.lat(),lng:result.geometry.location.lng()};
    }catch{return null;}
  }

  async function saveProfile(d){const h="@"+d.name.toLowerCase().replace(/[^a-z0-9]/g,"");
    const coords=await geocodeSuburb(d.suburb,d.state);
    const fields={name:d.name,handle:h,suburb:d.suburb,state:d.state,bio:d.bio,avatar_emoji:d.avatar_emoji||"🍰",delivery:d.delivery,pickup:d.pickup,lat:coords?.lat||null,lng:coords?.lng||null};
    // Item 23: update, not upsert. Sign-up always creates the profile row, and an upsert
    // also writes id, which the column grants refuse, so Go Live used to fail silently.
    let{data,error}=await supabase.from("profiles").update(fields).eq("id",session.user.id).select("id");
    if(!error&&!data?.length)({error}=await supabase.from("profiles").insert({id:session.user.id,...fields}));
    if(error){showError("Error saving");return false;}await loadProfile(session.user.id);return true;}
  async function addMenuItem(item){
    if(item.name.toLowerCase().trim()==="teapot"||item.name.toLowerCase().trim()==="a teapot"){
      setTeapotMode(true);return false;
    }
    const{error}=await supabase.from("menu_items").insert({seller_id:session.user.id,name:item.name,category:item.cat,price:parseFloat(item.price),description:item.desc,emoji:item.emoji,allergens:item.allergens,image_url:item.image_url||null});if(error){showError("Error adding");return false;}await loadProfile(session.user.id);await loadSellers();return true;}
  async function loadMyMenu(){if(!session?.user)return[];const{data}=await supabase.from("menu_items").select("*").eq("seller_id",session.user.id).eq("active",true);return data||[];}
  async function placeOrder(items,method,addr,fulfil=null){
    // One key per checkout attempt: a double tap or a retry of the same cart reuses it,
    // so the database returns the orders already placed instead of placing them twice.
    // A different cart or method gets a new key.
    const delivery=method==="delivery"&&chosenSuburb?{suburb:String(chosenSuburb.name||"").slice(0,100),lat:chosenSuburb.lat,lng:chosenSuburb.lng}:null;
    const attempt=JSON.stringify([items.map(i=>[i.item.id,i.qty]),method,method==="delivery"?addr.trim():"",fulfil,delivery]);
    if(checkoutKey.current?.attempt!==attempt)checkoutKey.current={attempt,key:crypto.randomUUID()};
    const{ok,placed,message}=await createOrders(supabase,{items,method,addr,fulfil,delivery,idempotencyKey:checkoutKey.current.key});
    if(!ok){showError(message);return null;}
    checkoutKey.current=null;
    // Fire notification emails in the background — the buyer doesn't wait on Resend.
    sendOrderEmails(supabase,placed);
    return true;
  }
  // ─── Places Search ────────────────────────────────────────────────────────
  const searchPlaces=async(input)=>{if(!input||input.length<3||!window.google?.maps?.places){setPlaceSuggestions([]);return;}try{const{suggestions}=await google.maps.places.AutocompleteSuggestion.fetchAutocompleteSuggestions({input,includedRegionCodes:["au"],includedPrimaryTypes:["geocode"]});if(suggestions?.length){setPlaceSuggestions(suggestions.map(s=>({description:s.placePrediction.text.text,place_id:s.placePrediction.placeId})));setShowDropdown(true);}else setPlaceSuggestions([]);setPlaceErr("");}catch(e){console.error("Places error:",e);setPlaceSuggestions([]);setPlaceErr("Suburb search isn't working right now. Use current location instead.");}};

  const selectPlace=async(placeId,desc)=>{setAddressSearch(desc);setShowDropdown(false);try{const{Place}=google.maps.places;const place=new Place({id:placeId});await place.fetchFields({fields:["location","addressComponents"]});const loc=place.location;const comp=place.addressComponents||[];const sub=comp.find(c=>c.types.includes("locality"))||comp.find(c=>c.types.includes("sublocality"));setChosenSuburb({name:sub?.longText||desc.split(",")[0],lat:loc.lat(),lng:loc.lng(),fullAddress:desc});closeLoc();}catch{setChosenSuburb({name:desc.split(",")[0],lat:-31.9505,lng:115.8605,fullAddress:desc});}};

  // Done, or choosing a place, returns to the screen Change was tapped on (e.g. the cart).
  const closeLoc=()=>{setLocOpen(false);setPlaceErr("");const from=locFrom.current;locFrom.current=null;if(from&&from!=="browse")setTab(from);};
  const useMyLocation=()=>{setPlaceErr("");if(!navigator.geolocation){setPlaceErr("Your browser can't share your location. Search for your suburb instead.");return;}navigator.geolocation.getCurrentPosition(pos=>{setChosenSuburb({name:"Current location",lat:pos.coords.latitude,lng:pos.coords.longitude,fullAddress:"Current location"});const away=locFrom.current&&locFrom.current!=="browse";closeLoc();showToast(away?"Location updated":"Showing bakers near you");},()=>setPlaceErr("We couldn't get your location. Check your browser's location setting, or search for your suburb."));};

  // ─── Auth Handlers ────────────────────────────────────────────────────────
  const handleLogin=async()=>{setAuthErr("");setAuthLoading(true);const{error}=await supabase.auth.signInWithPassword({email:authEmail,password:authPass});if(error)setAuthErr(error.message);else{setAuthEmail("");setAuthPass("");}setAuthLoading(false);};
  const handleSignup=async()=>{if(!authFirst||!authLast||!authEmail||!authPass||!authPhone||!authAddress||!authSuburb||!authPostcode){setAuthErr("Please fill in all fields.");return;}if(authPass.length<6){setAuthErr("Password must be at least 6 characters.");return;}setAuthErr("");setAuthLoading(true);const{error}=await supabase.auth.signUp({email:authEmail,password:authPass,options:{data:{name:`${authFirst} ${authLast}`,first_name:authFirst,last_name:authLast,phone:authPhone,address:`${authAddress}, ${authSuburb} ${authState} ${authPostcode}`,suburb:authSuburb,state:authState,postcode:authPostcode}}});if(error)setAuthErr(error.message);else{showToast("Account created!");setAuthScreen("login");}setAuthLoading(false);};
  const handleGoogleLogin=async()=>{saveOAuthReturn(authReturnRef.current||"browse");const{error}=await supabase.auth.signInWithOAuth({provider:"google",options:{redirectTo:window.location.origin}});if(error)setAuthErr(error.message);};
  const handleLogout=async()=>{await supabase.auth.signOut();setProfile(null);setCart([]);setOrder(null);setTab("browse");setView(null);setChosenSuburb(null);};
  const requireAuth=(returnTo)=>{if(!session){authReturnRef.current=returnTo;setShowAuth(true);setAuthScreen("login");return false;}return true;};

  // ─── Helpers ──────────────────────────────────────────────────────────────
  // Errors show in red for 5s (long enough to read); other toasts in green for 2.5s.
  // A new toast replaces the old one and restarts the timer.
  const toastTimer=useRef(null);
  const showToast=(msg,kind="ok")=>{clearTimeout(toastTimer.current);setToast({msg,kind});toastTimer.current=setTimeout(()=>setToast(null),kind==="error"?5000:2500);};
  const showError=msg=>showToast(msg,"error");
  const money=v=>"$"+Number(v||0).toFixed(2);
  const addCart=(seller,item)=>{if(seller?.orders_paused){showError("This kitchen is not currently accepting orders");return;}if(item?.sold_out){showError(`${item.name} is sold out`);return;}if(!requireAuth("cart"))return;setCart(p=>{const i=p.findIndex(c=>c.item.id===item.id);if(i>-1){const n=[...p];n[i]={...n[i],qty:n[i].qty+1};return n;}return[...p,{seller,item,qty:1}];});showToast(`Added ${item.name}`);};
  const rmCart=id=>setCart(p=>p.filter(c=>c.item.id!==id));
  const updQty=(id,d)=>setCart(p=>p.map(c=>c.item.id===id?{...c,qty:Math.max(1,c.qty+d)}:c));
  const cartN=cart.reduce((a,c)=>a+c.qty,0);
  const go=v=>setView(v);const back=()=>setView(null);

  const sellersAllDist=sellers.map(sv=>{
    const dist=(chosenSuburb&&sv.lat&&sv.lng)?Math.round(getDistance(chosenSuburb.lat,chosenSuburb.lng,sv.lat,sv.lng)*10)/10:-1;
    return{...sv,dist};
  });
  const sellersWithDist=sellersAllDist.filter(sv=>sv.dist===-1||sv.dist<=radius);
  // Kitchens just beyond the slider, so Browse can say how far the next one is (Product P2).
  const sellersBeyond=sellersAllDist.filter(sv=>sv.dist>radius);
  const handleNavClick=id=>{if((id==="sell"||id==="account"||id==="cart")&&!session){requireAuth(id);return;}setTab(id);setView(null);};

  // ━━━ 🫖 ERROR 418 ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  if(teapotMode)return<div style={{...s.page,display:"flex",alignItems:"center",justifyContent:"center",minHeight:"100vh",padding:20}} onClick={()=>setTeapotMode(false)}>
    <div style={{textAlign:"center",maxWidth:420}}>
      <div style={{fontSize:120,marginBottom:8,animation:"wobble 0.5s ease-in-out",filter:"drop-shadow(0 8px 24px rgba(0,0,0,0.15))"}}>🫖</div>
      <div style={{fontFamily:"monospace",fontSize:14,color:t.no,background:"#fef2f2",padding:"8px 16px",borderRadius:8,display:"inline-block",marginBottom:16,fontWeight:700,letterSpacing:1}}>HTTP 418</div>
      <div style={{fontSize:28,fontWeight:800,marginBottom:8,color:t.txt}}>I'm a Teapot</div>
      <div style={{fontSize:15,color:t.mut,lineHeight:1.7,marginBottom:8}}>The server refuses to brew coffee because it is, permanently, a teapot.</div>
      <div style={{fontSize:14,color:t.mut,lineHeight:1.7,marginBottom:24,fontStyle:"italic"}}>This is a baking platform, not a tea party.<br/>Although... we do accept scones. 🫡</div>
      <div style={{background:t.card,borderRadius:t.r,padding:16,boxShadow:t.sh,textAlign:"left",marginBottom:20}}>
        <div style={{fontFamily:"monospace",fontSize:12,color:t.mut,lineHeight:1.8}}>
          <span style={{color:t.no}}>POST</span> /api/menu-items<br/>
          <span style={{color:t.no}}>Status:</span> 418 I'm a Teapot<br/>
          <span style={{color:t.no}}>Body:</span> {`{ "item": "Teapot", "error": "Nice try." }`}<br/>
          <span style={{color:t.no}}>RFC:</span> 2324 — Hyper Text Coffee Pot Control Protocol<br/>
          <span style={{color:t.no}}>Suggestion:</span> Try listing a lamington instead.
        </div>
      </div>
      <div style={{fontSize:13,color:t.mut,marginBottom:12}}>Tap anywhere to return to reality</div>
      <style>{`@keyframes wobble { 0%{transform:rotate(0)} 25%{transform:rotate(-15deg)} 50%{transform:rotate(10deg)} 75%{transform:rotate(-5deg)} 100%{transform:rotate(0)} }`}</style>
    </div>
  </div>;

  // ━━━ LOADING ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  if(initialLoading)return<div style={{...s.page,display:"flex",alignItems:"center",justifyContent:"center"}}><div style={{textAlign:"center"}}><div style={{fontSize:48}}>🍰</div><div style={{marginTop:12,color:t.mut}}>Loading...</div></div></div>;

  // ━━━ AUTH MODAL ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  const authModal=showAuth?<div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:200,display:"flex",alignItems:"center",justifyContent:"center",padding:16}} onClick={()=>{authReturnRef.current=null;setShowAuth(false);}}>
    <div style={{width:"100%",maxWidth:440,maxHeight:"90vh",overflowY:"auto",borderRadius:t.r,background:t.card,boxShadow:"0 16px 48px rgba(0,0,0,0.2)",padding:24,position:"relative"}} onClick={e=>e.stopPropagation()}>
      <button onClick={()=>{authReturnRef.current=null;setShowAuth(false);}} style={{position:"absolute",top:12,right:12,background:"none",border:"none",cursor:"pointer",color:t.mut,padding:4}}><I d={ic.x} s={20}/></button>
      {authScreen==="login"&&<>
        <div style={{textAlign:"center",marginBottom:20}}><img src="/logo-full.png" alt="HomeBaked" style={{maxWidth:160,height:"auto",margin:"0 auto 8px"}} onError={e=>{e.target.style.display="none"}}/></div>
        <div style={{fontWeight:700,fontSize:18,marginBottom:16}}>Sign in</div>
        <div style={{marginBottom:12}}><label style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Email</label><input style={s.inp} type="email" placeholder="you@example.com" value={authEmail} onChange={e=>{setAuthEmail(e.target.value);setAuthErr("");}}/></div>
        <div style={{marginBottom:16}}><label style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Password</label><input style={s.inp} type="password" placeholder="••••••••" value={authPass} onChange={e=>{setAuthPass(e.target.value);setAuthErr("");}} onKeyDown={e=>e.key==="Enter"&&handleLogin()}/></div>
        {authErr&&<div style={{padding:"10px 14px",background:"#fef2f2",borderRadius:t.rs,color:t.no,fontSize:13,marginBottom:12}}>{authErr}</div>}
        <button style={{...s.btn(true),opacity:authLoading?0.6:1}} onClick={handleLogin} disabled={authLoading}>{authLoading?"Signing in...":"Sign In"}</button>
        <div style={{display:"flex",alignItems:"center",gap:12,margin:"16px 0"}}><div style={{flex:1,height:1,background:t.bdr}}/><span style={{fontSize:12,color:t.mut}}>or</span><div style={{flex:1,height:1,background:t.bdr}}/></div>
        <button style={{...s.btn(false),display:"flex",alignItems:"center",justifyContent:"center",gap:10}} onClick={handleGoogleLogin}><GoogleIcon/> Continue with Google</button>
        <div style={{display:"flex",justifyContent:"space-between",marginTop:14,fontSize:13}}>
          <button style={{background:"none",border:"none",color:t.acc,cursor:"pointer",fontSize:13,padding:0}} onClick={()=>{setAuthScreen("signup");setAuthErr("");}}>Create account</button>
          <button style={{background:"none",border:"none",color:t.mut,cursor:"pointer",fontSize:13,padding:0}} onClick={()=>{setAuthScreen("forgot");setAuthErr("");}}>Forgot password?</button>
        </div>
      </>}
      {authScreen==="signup"&&<>
        <div style={{textAlign:"center",marginBottom:16}}><img src="/logo-full.png" alt="HomeBaked" style={{maxWidth:140,height:"auto",margin:"0 auto 4px"}} onError={e=>{e.target.style.display="none"}}/></div>
        <div style={{fontWeight:700,fontSize:18,marginBottom:16}}>Create Account</div>
        <div style={{display:"flex",gap:8,marginBottom:12}}><div style={{flex:1}}><label style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>First name *</label><input style={s.inp} placeholder="Sarah" value={authFirst} onChange={e=>setAuthFirst(e.target.value)}/></div><div style={{flex:1}}><label style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Last name *</label><input style={s.inp} placeholder="Smith" value={authLast} onChange={e=>setAuthLast(e.target.value)}/></div></div>
        <div style={{marginBottom:12}}><label style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Email *</label><input style={s.inp} type="email" placeholder="sarah@example.com" value={authEmail} onChange={e=>setAuthEmail(e.target.value)}/></div>
        <div style={{marginBottom:12}}><label style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Phone *</label><input style={s.inp} type="tel" placeholder="0412 345 678" value={authPhone} onChange={e=>setAuthPhone(e.target.value)}/></div>
        <div style={{marginBottom:12}}><label style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Street address *</label><input style={s.inp} placeholder="123 Baker Street" value={authAddress} onChange={e=>setAuthAddress(e.target.value)}/></div>
        <div style={{display:"flex",gap:8,marginBottom:12}}><div style={{flex:2}}><label style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Suburb *</label><input style={s.inp} placeholder="Subiaco" value={authSuburb} onChange={e=>setAuthSuburb(e.target.value)}/></div><div style={{flex:1}}><label style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}} htmlFor="auth-state">State</label><select id="auth-state" style={s.sel} value={authState} onChange={e=>setAuthState(e.target.value)}>{["WA","NSW","VIC","QLD","SA","TAS","NT","ACT"].map(x=><option key={x}>{x}</option>)}</select></div><div style={{flex:1}}><label style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Postcode *</label><input style={s.inp} placeholder="6008" value={authPostcode} onChange={e=>setAuthPostcode(e.target.value)}/></div></div>
        <div style={{marginBottom:16}}><label style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Password * (min 6 chars)</label><input style={s.inp} type="password" placeholder="••••••••" value={authPass} onChange={e=>setAuthPass(e.target.value)}/></div>
        {authErr&&<div style={{padding:"10px 14px",background:"#fef2f2",borderRadius:t.rs,color:t.no,fontSize:13,marginBottom:12}}>{authErr}</div>}
        <button style={{...s.btn(true),opacity:authLoading?0.6:1}} onClick={handleSignup} disabled={authLoading}>{authLoading?"Creating...":"Create Account"}</button>
        <div style={{display:"flex",alignItems:"center",gap:12,margin:"16px 0"}}><div style={{flex:1,height:1,background:t.bdr}}/><span style={{fontSize:12,color:t.mut}}>or</span><div style={{flex:1,height:1,background:t.bdr}}/></div>
        <button style={{...s.btn(false),display:"flex",alignItems:"center",justifyContent:"center",gap:10}} onClick={handleGoogleLogin}><GoogleIcon/> Continue with Google</button>
        <button style={{background:"none",border:"none",color:t.acc,cursor:"pointer",fontSize:13,padding:0,marginTop:12}} onClick={()=>setAuthScreen("login")}>← Already have an account? Sign in</button>
      </>}
      {authScreen==="forgot"&&<>
        <div style={{fontWeight:700,fontSize:18,marginBottom:16}}>Reset Password</div>
        <input style={{...s.inp,marginBottom:12}} type="email" placeholder="you@example.com" value={authEmail} onChange={e=>setAuthEmail(e.target.value)}/>
        <button style={s.btn(true)} onClick={async()=>{await supabase.auth.resetPasswordForEmail(authEmail);showToast("Check your email");}}>Send Reset Link</button>
        <button style={{background:"none",border:"none",color:t.acc,cursor:"pointer",fontSize:13,padding:0,marginTop:12}} onClick={()=>setAuthScreen("login")}>← Back</button>
      </>}
    </div>
  </div>:null;

  // ━━━ LANDING PAGE ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  if(!chosenSuburb&&!session){
    const doSearch=(val)=>{setAddressSearch(val);if(val.length<3){setPlaceSuggestions([]);setShowDropdown(false);return;}clearTimeout(debounceRef.current);debounceRef.current=setTimeout(()=>{if(window.google?.maps?.places)searchPlaces(val);else{setPlaceSuggestions([]);setShowDropdown(false);}},300);};
    return<div style={{...s.page,display:"flex",alignItems:"center",justifyContent:"center",padding:20,minHeight:"100vh"}}>
      <div style={{width:"100%",maxWidth:500,textAlign:"center"}}>
        <img src="/logo-full.png" alt="HomeBaked" style={{maxWidth:280,width:"100%",height:"auto",margin:"0 auto 16px"}} onError={e=>{e.target.style.display="none"}}/>
        <link href="https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,400;0,500;0,600;1,400;1,500;1,600&display=swap" rel="stylesheet"/>
        <div style={{fontSize:20,color:t.txt,lineHeight:1.6,marginBottom:28,padding:"0 10px",fontWeight:500,fontFamily:"'Playfair Display',Georgia,serif",fontStyle:"italic"}}>Discover homemade <span style={{color:t.pri,fontWeight:600}}>cakes</span>, <span style={{color:t.pri,fontWeight:600}}>biscuits</span>, <span style={{color:t.pri,fontWeight:600}}>preserves</span> and <span style={{color:t.pri,fontWeight:600}}>sweets</span> from bakers in your neighbourhood.</div>
        <div style={{position:"relative",maxWidth:400,margin:"0 auto"}}>
          <div style={{position:"relative"}}>
            <input style={{...s.inp,paddingLeft:40,fontSize:16,padding:"16px 16px 16px 44px",borderRadius:14,boxShadow:"0 2px 8px rgba(0,0,0,0.08)"}} placeholder="Enter your address or suburb..." value={addressSearch} onChange={e=>doSearch(e.target.value)} onFocus={()=>{if(placeSuggestions.length)setShowDropdown(true);}}/>
            <span style={{position:"absolute",left:14,top:"50%",transform:"translateY(-50%)",color:t.acc}}><I d={ic.loc} s={20}/></span>
            {addressSearch&&<button onClick={()=>{setAddressSearch("");setPlaceSuggestions([]);setShowDropdown(false);}} style={{position:"absolute",right:12,top:"50%",transform:"translateY(-50%)",background:"none",border:"none",cursor:"pointer",color:t.mut,padding:4}}><I d={ic.x} s={16}/></button>}
          </div>
          {showDropdown&&placeSuggestions.length>0&&<div style={{position:"absolute",top:"100%",left:0,right:0,marginTop:4,background:t.card,borderRadius:t.rs,boxShadow:"0 8px 24px rgba(0,0,0,0.12)",border:`1px solid ${t.bdr}`,zIndex:10,maxHeight:300,overflowY:"auto"}}>{placeSuggestions.map((p,i)=><button key={p.place_id||i} onClick={()=>{if(p._sub){setChosenSuburb(p._sub);setAddressSearch(p.description);setShowDropdown(false);}else selectPlace(p.place_id,p.description);}} style={{display:"flex",alignItems:"center",gap:10,width:"100%",padding:"12px 16px",border:"none",background:"none",cursor:"pointer",fontSize:14,color:t.txt,textAlign:"left",borderBottom:`1px solid ${t.bdr}`}} onMouseEnter={e=>e.currentTarget.style.background=t.bg} onMouseLeave={e=>e.currentTarget.style.background="none"}><I d={ic.loc} s={16} c={t.lit}/><span style={{flex:1,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{p.description}</span></button>)}</div>}
          <button onClick={()=>{navigator.geolocation?.getCurrentPosition(pos=>{setChosenSuburb({name:"Current location",lat:pos.coords.latitude,lng:pos.coords.longitude,fullAddress:"Current location"});setAddressSearch("Current location");},()=>showError("Couldn't get your location — please allow location access"));}} style={{display:"flex",alignItems:"center",gap:8,margin:"12px auto 0",background:"none",border:"none",cursor:"pointer",color:t.acc,fontSize:14,fontWeight:500,padding:4}}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="4"/><line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/></svg>
            Use current location
          </button>
        </div>
        <div style={{marginTop:24,display:"flex",gap:12,justifyContent:"center",flexWrap:"wrap"}}>
          <button style={{...s.btnS(false),fontSize:13}} onClick={()=>{setAuthScreen("login");setShowAuth(true);}}>Sign in</button>
          <button style={{...s.btnS(true),fontSize:13}} onClick={()=>{setAuthScreen("signup");setShowAuth(true);}}>Create account</button>
        </div>
      </div>
      {authModal}
      {toast&&<Toast toast={toast} z={300}/>}
    </div>;
  }

  // ━━━ MAIN APP ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  const ToastEl=toast?<Toast toast={toast} z={300}/>:null;
  const navItems=[{id:"browse",img:"/nav-browse.png",icon:ic.home,label:"Browse"},{id:"cart",img:"/nav-cart.png",icon:ic.cart,label:`Order${cartN?` (${cartN})`:""}`},{id:"sell",img:"/nav-sell.png",icon:ic.store,label:"Sell"},{id:"account",img:"/nav-account.png",icon:ic.user,label:"Account"}];


  // ─── Browse Search ─────────────────────────────────────────────────────────
  const browseSearchBar=<div style={{padding:`0 ${s.px}px`,marginBottom:10}}><div style={{position:"relative"}}>
    <input style={{...s.inp,paddingLeft:38}} placeholder="Search address or suburb..." aria-label="Search address or suburb" onFocus={()=>setLocOpen(true)} ref={el=>{searchRef.current=el;if(el&&!el._hb){el._hb=true;let tm=null;el.addEventListener("input",ev=>{const v=ev.target.value;clearTimeout(tm);tm=setTimeout(()=>{setAddressSearch(v);if(v.length<3){setPlaceSuggestions([]);setShowDropdown(false);return;}if(window.google?.maps?.places)searchPlaces(v);else{setPlaceSuggestions([]);setShowDropdown(false);setPlaceErr("Suburb search isn't available right now. Use current location instead.");}},300);});}}}/>
    <span style={{position:"absolute",left:12,top:"50%",transform:"translateY(-50%)",color:t.mut,pointerEvents:"none"}}><I d={ic.loc} s={16}/></span>
    {showDropdown&&placeSuggestions.length>0&&<div style={{position:"absolute",top:"100%",left:0,right:0,marginTop:4,background:t.card,borderRadius:t.rs,boxShadow:"0 8px 24px rgba(0,0,0,0.12)",border:`1px solid ${t.bdr}`,zIndex:10,maxHeight:300,overflowY:"auto"}}>{placeSuggestions.map((p,i)=><button key={p.place_id||i} onClick={()=>selectPlace(p.place_id,p.description)} style={{display:"flex",alignItems:"center",gap:10,width:"100%",padding:"12px 16px",border:"none",background:"none",cursor:"pointer",fontSize:14,color:t.txt,textAlign:"left",borderBottom:`1px solid ${t.bdr}`}} onMouseEnter={e=>e.currentTarget.style.background=t.bg} onMouseLeave={e=>e.currentTarget.style.background="none"}><I d={ic.loc} s={16} c={t.lit}/><span style={{flex:1,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{p.description}</span></button>)}</div>}
  </div>
  {locOpen&&<div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",marginTop:8}}><button type="button" onClick={useMyLocation} style={{...s.btnS(false),minHeight:44,display:"flex",alignItems:"center",gap:6}}><I d={ic.loc} s={14} c={t.acc}/> Use current location</button><button type="button" onClick={closeLoc} style={{...s.btnS(false),minHeight:44}}>Done</button></div>}
  {placeErr&&<div role="alert" style={{fontSize:12,color:"#b91c1c",marginTop:6}}>{placeErr}</div>}
  </div>;

  // ─── Lightbox ──────────────────────────────────────────────────────────────
  const openLightbox=(images,index)=>setLightbox({images,index});
  const closeLightbox=()=>setLightbox(null);
  const lbPrev=()=>setLightbox(p=>p?{...p,index:(p.index-1+p.images.length)%p.images.length}:null);
  const lbNext=()=>setLightbox(p=>p?{...p,index:(p.index+1)%p.images.length}:null);
  const lbGo=(i)=>setLightbox(p=>p?{...p,index:i}:null);

  const mobileHeader=bp.mobile?<div style={{padding:"12px 16px 8px"}}><div style={{display:"flex",alignItems:"center",justifyContent:"space-between"}}><div style={{display:"flex",alignItems:"center",gap:10}}><img src="/logo-hb.png" alt="HB" style={{height:32,width:"auto"}} onError={e=>{e.target.style.display="none"}}/><div><div style={{fontSize:18,fontWeight:800}}><span style={{color:t.pri}}>Home</span>Baked</div><button onClick={()=>changeLocation()} style={{fontSize:11,color:t.acc,background:"none",border:"none",cursor:"pointer",padding:0,display:"flex",alignItems:"center",gap:4}}><I d={ic.loc} s={12} c={t.acc}/> {chosenSuburb?.name||"Perth"} · {radius}km <span style={{color:"#57534e",textDecoration:"underline",marginLeft:2}}>Change</span></button></div></div>
    {session?<div style={{width:32,height:32,borderRadius:10,background:t.priL,display:"flex",alignItems:"center",justifyContent:"center",fontSize:14,cursor:"pointer"}} onClick={()=>{setTab("account");setView(null);}}>{profile?.first_name?.[0]||"?"}</div>:<button onClick={()=>setShowAuth(true)} style={{...s.btnS(true),fontSize:11}}>Sign in</button>}
  </div></div>:null;

  // ─── Browse Header ────────────────────────────────────────────────────────
  const browseHeader=<>
    {mobileHeader}
    {!bp.mobile&&<div style={{padding:"0 0 8px",display:"flex",justifyContent:"space-between",alignItems:"center"}}><div style={{fontSize:13,color:t.mut,display:"flex",alignItems:"center",gap:6}}><I d={ic.loc} s={14} c={t.acc}/> Showing bakers within {radius}km of <strong style={{color:t.txt}}>{chosenSuburb?.fullAddress||chosenSuburb?.name||"Perth"}</strong></div><button onClick={()=>changeLocation()} style={{...s.btnS(false),fontSize:12}}>Change location</button></div>}
  </>;

  // ─── Browse ───────────────────────────────────────────────────────────────

  // ─── Seller Page ──────────────────────────────────────────────────────────

  // ─── Cart ─────────────────────────────────────────────────────────────────

  // ─── Sell ─────────────────────────────────────────────────────────────────

  // ─── Account ──────────────────────────────────────────────────────────────

  // ─── Menu Item Form ───────────────────────────────────────────────────────

  // ─── Context for the screens (item 16) ───────────────────────────────────
  const changeLocation=()=>{if(!session&&!chosenSuburb)return;locFrom.current=tab;setTab("browse");setView(null);setLocOpen(true);setTimeout(()=>{searchRef.current?.focus();searchRef.current?.scrollIntoView?.({block:"center"});},50);};
  const ctx={addCart,addMenuItem,back,bp,cart,catF,changeLocation,chosenSuburb,geocodeSuburb,go,handleLogout,handleNavClick,loadMyMenu,loadProfile,loadSellers,mobileHeader,money,navItems,onboardStep,openLightbox,order,placeOrder,profile,radius,rmCart,s,saveProfile,sellForm,sellersBeyond,sellersLoading,sellersWithDist,session,setCart,setCatF,setOnboardStep,setOrder,setSellForm,setRadius,setShowAuth,setSort,setTab,setView,showError,showToast,sort,tab,toast,updQty,view};

  // ━━━ COMPLETE PROFILE ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // (After the landing page check: that one needs no session, this one needs a session.)
  if(session&&profileIncomplete)return<AppCtx.Provider value={ctx}><CompleteProfile/></AppCtx.Provider>;

  // ━━━ RENDER ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  return<AppCtx.Provider value={ctx}><div style={s.page}>
    <SkStyle/>
    {ToastEl}{authModal}
    {lightbox&&<div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.9)",zIndex:300,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center"}} onClick={closeLightbox}>
      <button aria-label="Close photo" onClick={closeLightbox} style={{position:"absolute",top:16,right:16,background:"rgba(255,255,255,0.15)",border:"none",cursor:"pointer",width:40,height:40,borderRadius:20,display:"flex",alignItems:"center",justifyContent:"center",zIndex:2}}><I d={ic.x} s={22} c="#fff"/></button>
      <div style={{position:"absolute",top:20,left:"50%",transform:"translateX(-50%)",color:"rgba(255,255,255,0.7)",fontSize:14,fontWeight:500}}>{lightbox.index+1} / {lightbox.images.length}</div>
      {lightbox.images.length>1&&<button onClick={e=>{e.stopPropagation();lbPrev();}} style={{position:"absolute",left:12,top:"50%",transform:"translateY(-50%)",background:"rgba(255,255,255,0.15)",border:"none",cursor:"pointer",width:44,height:44,borderRadius:22,display:"flex",alignItems:"center",justifyContent:"center",zIndex:2}}><I d={ic.back} s={22} c="#fff"/></button>}
      {lightbox.images.length>1&&<button onClick={e=>{e.stopPropagation();lbNext();}} style={{position:"absolute",right:12,top:"50%",transform:"translateY(-50%)",background:"rgba(255,255,255,0.15)",border:"none",cursor:"pointer",width:44,height:44,borderRadius:22,display:"flex",alignItems:"center",justifyContent:"center",zIndex:2}}><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M12 5l7 7-7 7"/></svg></button>}
      <img src={lightbox.images[lightbox.index].image_url} alt={lightbox.images[lightbox.index].caption||""} style={{maxWidth:"90vw",maxHeight:"80vh",objectFit:"contain",borderRadius:8}} onClick={e=>e.stopPropagation()}/>
      {lightbox.images[lightbox.index].caption&&<div style={{color:"#fff",fontSize:15,marginTop:12,textAlign:"center",padding:"0 20px",maxWidth:500,lineHeight:1.5}}>{lightbox.images[lightbox.index].caption}</div>}
      {lightbox.images.length>1&&lightbox.images.length<=12&&<div style={{display:"flex",gap:6,marginTop:16}}>{lightbox.images.map((_,i)=><button key={i} onClick={e=>{e.stopPropagation();lbGo(i);}} style={{width:8,height:8,borderRadius:4,border:"none",cursor:"pointer",background:i===lightbox.index?"#fff":"rgba(255,255,255,0.3)"}}/>)}</div>}
    </div>}
    <NavBar/>
    <div style={s.shell}>
      {view?.type==="admin"&&session?<Suspense fallback={<div style={{padding:16,color:t.mut}}>Loading…</div>}><Admin/></Suspense>
        :view?.type==="seller"?<SellerPage x={view.data}/>
        :tab==="browse"?<>{browseHeader}{browseSearchBar}<Browse/></>
        :tab==="cart"?<Cart/>
        :!session?null
        :tab==="account"?<Account/>
        :<Sell/>}
    </div>
  </div></AppCtx.Provider>;
}
