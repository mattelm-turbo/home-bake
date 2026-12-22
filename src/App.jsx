import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { SuburbPicker } from "./screens/SuburbPicker.jsx";
import { AddressPicker } from "./screens/AddressPicker.jsx";
import { placesAvailable, streetLine } from "./lib/places.js";
import { PERTH, currentPosition, loadSuburbs, matchSuburb, nearestSuburb, rememberSuburb, savedSuburb, suburbLabel } from "./lib/suburbs.js";
import { createOrders, sendOrderEmails } from "./lib/orders.js";
import { PUBLIC_PROFILE_COLUMNS, loadMyProfile } from "./lib/profiles.js";
import { addLine, clearPending, readCart, rebuildCart, saveCart, savePending, takePending } from "./lib/cartStore.js";
import { AppCtx } from "./appContext.js";
import { supabase } from "./supabaseClient";
import { getDistance, ic, mkCss, t, useBreakpoint } from "./theme.js";
import { GoogleIcon, I, EmptyIcon, SkStyle, Toast } from "./ui.jsx";
import { Account } from "./screens/Account.jsx";
import { Browse } from "./screens/Browse.jsx";
import { Cart } from "./screens/Cart.jsx";
import { CompleteProfile } from "./screens/CompleteProfile.jsx";
import { useDialog } from "./lib/useDialog.js";
import { pathFor, screenFor } from "./lib/routes.js";
import { ResetPassword } from "./screens/ResetPassword.jsx";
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

// Links in our account emails come back with their result after the # (read once, before Supabase clears it).
const LINK_HASH=typeof window==="undefined"?"":window.location.hash;
const RECOVERY_ON_LOAD=/[#&]type=recovery(&|$)/.test(LINK_HASH);
const EXPIRED_LINK_ON_LOAD=/[#&]error_code=otp_expired(&|$)/.test(LINK_HASH);
const MIN_PASSWORD=8;// also set in Supabase Auth
// Remembered suburb on this device; someone opening a shared shop link without one starts at Perth and can change it.
const firstSuburb=()=>savedSuburb()||(screenFor(window.location).view?.type==="seller"?{...PERTH,auto:true,fullAddress:suburbLabel(PERTH)}:null);
const EMPTY_SELL_FORM={name:"",suburb:"",state:"WA",bio:"",delivery:true,pickup:true};

export default function App(){
  const bp=useBreakpoint();const s=mkCss(bp);
  const[session,setSession]=useState(null);
  const[recovery,setRecovery]=useState(RECOVERY_ON_LOAD);
  const[showAuth,setShowAuth]=useState(EXPIRED_LINK_ON_LOAD);
  const[authScreen,setAuthScreen]=useState(EXPIRED_LINK_ON_LOAD?"forgot":"login");// login | signup | forgot | confirm | resetSent
  const[authEmail,setAuthEmail]=useState("");
  const[authPass,setAuthPass]=useState("");
  const[authFirst,setAuthFirst]=useState("");
  const[authLast,setAuthLast]=useState("");
  const[authPhone,setAuthPhone]=useState("");
  const[authAddress,setAuthAddress]=useState("");
  const[authSuburb,setAuthSuburb]=useState("");
  const[authState,setAuthState]=useState("WA");
  const[authPostcode,setAuthPostcode]=useState("");const[authSbInit,setAuthSbInit]=useState("");
  const[authErr,setAuthErr]=useState(EXPIRED_LINK_ON_LOAD?"That link has expired or was already used. Enter your email to get a new one.":"");
  const[authLoading,setAuthLoading]=useState(false);
  const[initialLoading,setInitialLoading]=useState(true);
  // The buyer's suburb, from the built-in list (or "Near X" from their location). Remembered on this device.
  const[chosenSuburb,setChosenSuburb]=useState(firstSuburb);
  useEffect(()=>{rememberSuburb(chosenSuburb);},[chosenSuburb]);
  // Change location (owner, 15 Dec): opens the search bar with "Use current location" instead of
  // clearing the place, which left signed-in users with nothing to pick from.
  const[locOpen,setLocOpen]=useState(false);const locFrom=useRef(null);const[placeErr,setPlaceErr]=useState("");const[locMsg,setLocMsg]=useState("");const searchRef=useRef(null);
  const[tab,setTab]=useState(()=>screenFor(window.location).tab);
  const[view,setView]=useState(()=>{const v=screenFor(window.location).view;return v?.type==="seller"?v:null;});
  const[cart,setCart]=useState([]);
  const[catF,setCatF]=useState("All");
  const[sort,setSort]=useState("distance");
  const[radius,setRadius]=useState(25);// Browse slider: 1–50 km, starts at 25
  const[profile,setProfile]=useState(null);
  const[profileIncomplete,setProfileIncomplete]=useState(false);
  const[sellers,setSellers]=useState([]);
  const[sellersLoading,setSellersLoading]=useState(true);const[sellersError,setSellersError]=useState(false);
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
  const checkoutKey=useRef(null);
  // Whose saved cart has been put back (cartStore.js); null until the shops have loaded.
  const restoredCartRef=useRef(null);

  // Auth
  useEffect(()=>{showAuthRef.current=showAuth;},[showAuth]);
  useEffect(()=>{
    // Signed out: only Browse and shop pages can stay open.
    const leavePrivate=()=>{setTab("browse");setView(v=>v?.type==="seller"?v:null);};
    supabase.auth.getSession().then(({data:{session:s}})=>{setSession(s);setInitialLoading(false);if(!s)leavePrivate();else if(window.location.hash==="#admin")setView({type:"admin"});},()=>{leavePrivate();setInitialLoading(false);});
    const{data:{subscription}}=supabase.auth.onAuthStateChange((event,s)=>{
      if(event==="PASSWORD_RECOVERY")setRecovery(true);
      if(!s)setRecovery(false);
      setSession(s);
      // Onboarding answers and step belong to one person: a sign-out or a different user starts clean,
      // so the next person on the device gets their own council gate and an empty form (QA, 70f7ac1).
      const uid=s?.user?.id??null;
      if(uid!==onboardingUidRef.current){onboardingUidRef.current=uid;setOnboardStep(0);setSellForm(EMPTY_SELL_FORM);setCart([]);setOrder(null);restoredCartRef.current=null;}
      // Signed out from elsewhere (another tab, expired session): leave screens that need an account.
      if(!s){if(event==="INITIAL_SESSION")leavePrivate();else{setTab("browse");setView(null);}return;}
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
  useEffect(()=>{if(session?.user){loadProfile(session.user.id);if(!chosenSuburb)setChosenSuburb({...PERTH,auto:true,fullAddress:suburbLabel(PERTH)});}else{setProfile(null);}loadSellers();},[session]);

  // The order survives a refresh, and an item added while signed out is there after sign-in.
  useEffect(()=>{const uid=session?.user?.id;if(uid&&restoredCartRef.current===uid)saveCart(uid,cart);},[cart,session]);
  useEffect(()=>{const uid=session?.user?.id;if(!uid||sellersLoading||!sellers.length||restoredCartRef.current===uid)return;
    restoredCartRef.current=uid;
    let next=rebuildCart(readCart(uid),sellers);
    const p=takePending();
    if(p){const[line]=rebuildCart([{...p,q:1}],sellers);
      if(!line)showError("That item is no longer available");
      else if(canAdd(line.seller,line.item)){next=addLine(next,line.seller,line.item);showToast(`Added ${line.item.name}`);}}
    if(next.length)setCart(next);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per sign-in, when the shops are loaded.
  },[session,sellersLoading,sellers]);

  // After sign-up or sign-in, a device with no chosen suburb uses the profile's suburb, not Perth (Product, 16 Dec).
  useEffect(()=>{if(!profile?.suburb||!profile?.state||(chosenSuburb&&!chosenSuburb.auto))return;let live=true;
    loadSuburbs().then(list=>{const m=live&&matchSuburb(list,profile.suburb,profile.state);
      if(m)setChosenSuburb(c=>(c&&!c.auto)?c:{id:m.id,name:m.name,state:m.state,lat:m.lat,lng:m.lng,fullAddress:suburbLabel(m)});},()=>{});
    return()=>{live=false;};
  // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the profile's suburb changes; chosenSuburb is re-checked inside the setter.
  },[profile?.suburb,profile?.state]);

  // Item 13: the address follows the screen, so Back, refresh and shared shop links work.
  const signedInRef=useRef(false);useEffect(()=>{signedInRef.current=!!session;},[session]);
  const firstPath=useRef(true);const viewKey=view?`${view.type}:${view.id||""}`:"";
  useEffect(()=>{if(initialLoading||(!session&&window.location.hash==="#admin"))return;
    const path=pathFor(tab,view),now=window.location.pathname+window.location.hash;
    if(path!==now)window.history[firstPath.current?"replaceState":"pushState"](null,"",path);
    firstPath.current=false;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- viewKey stands for view.
  },[tab,viewKey,initialLoading,session]);
  useEffect(()=>{const onPop=()=>{const to=screenFor(window.location);
      if(!signedInRef.current&&(to.tab!=="browse"||to.view?.type==="admin")){if(to.view?.type==="admin")return;to.tab="browse";to.view=null;window.history.replaceState(null,"","/");}
      if(to.tab!=="cart")setOrder(null);
      setLightbox(null);setTab(to.tab);setView(to.view);};
    window.addEventListener("popstate",onPop);return()=>window.removeEventListener("popstate",onPop);},[]);

  // Reset scroll to top when switching tabs, opening/closing a shop, or placing an order
  useEffect(()=>{window.scrollTo(0,0);},[tab,viewKey,order]);

  // ─── DB Functions ─────────────────────────────────────────────────────────
  async function loadProfile(){const data=await loadMyProfile(supabase);if(data){setProfile(data);setProfileIncomplete(!data.phone||!data.suburb||!data.first_name);}else{setProfile(null);setProfileIncomplete(false);}}
  async function loadSellers(){
    setSellersLoading(true);
    // Only kitchens with something on the menu: not every buyer's profile (item 19).
    const{data,error}=await supabase.from("profiles").select(`${PUBLIC_PROFILE_COLUMNS}, menu_items!inner(*), gallery_images(*)`).eq("menu_items.active",true).order("created_at",{ascending:false});
    setSellersError(!!error||!data);
    if(error||!data){setSellersLoading(false);return;}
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
  // A seller's suburb from the built-in list: {lat, lng}, or null if it isn't on it.
  async function suburbCoords(suburb,state){try{const m=matchSuburb(await loadSuburbs(),suburb,state);return m?{lat:m.lat,lng:m.lng}:null;}catch{return null;}}

  async function saveProfile(d){const h="@"+d.name.toLowerCase().replace(/[^a-z0-9]/g,"");
    const coords=await suburbCoords(d.suburb,d.state);if(!coords){showError("Pick your suburb from the list");return false;}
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
  async function loadMyMenu(){if(!session?.user)return[];const{data,error}=await supabase.from("menu_items").select("*").eq("seller_id",session.user.id).eq("active",true);return error?null:data||[];}// null = couldn't load
  async function placeOrder(items,method,addr,fulfil=null,address=null){
    // One key per checkout attempt: a double tap or a retry of the same cart reuses it,
    // so the database returns the orders already placed instead of placing them twice.
    // A different cart or method gets a new key.
    const delivery=method==="delivery"&&chosenSuburb?.id?(address?{suburb_id:chosenSuburb.id,address}:{suburb_id:chosenSuburb.id}):null;
    const attempt=JSON.stringify([items.map(i=>[i.item.id,i.qty]),method,method==="delivery"?addr.trim():"",fulfil,delivery]);
    if(checkoutKey.current?.attempt!==attempt)checkoutKey.current={attempt,key:crypto.randomUUID()};
    const{ok,placed,message}=await createOrders(supabase,{items,method,addr,fulfil,delivery,idempotencyKey:checkoutKey.current.key});
    if(!ok){showError(message);return null;}
    checkoutKey.current=null;
    // Fire notification emails in the background — the buyer doesn't wait on Resend.
    sendOrderEmails(supabase,placed);
    return true;
  }
  // ─── Location ─────────────────────────────────────────────────────────────
  // Done, or choosing a place, returns to the screen Change was tapped on (e.g. the cart).
  const closeLoc=()=>{setLocOpen(false);setPlaceErr("");const from=locFrom.current;locFrom.current=null;if(from&&from!=="browse")setTab(from);};
  const pickSuburb=sub=>{setLocMsg("");setChosenSuburb({id:sub.id,name:sub.name,state:sub.state,lat:sub.lat,lng:sub.lng,fullAddress:suburbLabel(sub)});closeLoc();};
  // The nearest listed suburb to the browser's location; Perth, WA when it's denied, unavailable or takes over 8 s.
  const useMyLocation=async()=>{setPlaceErr("");const pos=await currentPosition();let sub=null;if(pos){try{sub=nearestSuburb(await loadSuburbs(),pos.lat,pos.lng);}catch{sub=null;}}
    const away=locFrom.current&&locFrom.current!=="browse";
    if(sub){setLocMsg("");setChosenSuburb({id:sub.id,name:sub.name,state:sub.state,lat:sub.lat,lng:sub.lng,near:true,fullAddress:`Near ${suburbLabel(sub)}`});closeLoc();showToast(away?"Location updated":`Showing bakers near ${sub.name}`);return;}
    // Denied, unavailable or too slow: say so (Product, 16 Dec). Keep a suburb the person chose; otherwise Perth.
    const keep=chosenSuburb&&!chosenSuburb.auto;
    if(!keep)setChosenSuburb({...PERTH,fullAddress:suburbLabel(PERTH)});
    closeLoc();if(away){setTab("browse");setView(null);}
    setLocMsg(keep?"Couldn't get your location. Search for your suburb instead.":"Couldn't get your location. Showing Perth. Search for your suburb instead.");};

  // ─── Auth Handlers ────────────────────────────────────────────────────────
  const handleLogin=async()=>{setAuthErr("");setAuthLoading(true);const{error}=await supabase.auth.signInWithPassword({email:authEmail,password:authPass});if(error?.code==="email_not_confirmed")setAuthScreen("confirm");else if(error)setAuthErr(error.message);else{setAuthEmail("");setAuthPass("");}setAuthLoading(false);};
  // Google address search fills the street, suburb and postcode; the suburb must be one from our list.
  const onSignupAddress=async p=>{setAuthAddress(streetLine(p));if(p.postcode)setAuthPostcode(p.postcode);let m=null;try{m=matchSuburb(await loadSuburbs(),p.suburb,p.state);}catch{m=null;}
    if(m){setAuthSuburb(m.name);setAuthState(m.state);setAuthSbInit(suburbLabel(m));}};
  const handleSignup=async()=>{if(!authFirst||!authLast||!authEmail||!authPass||!authPhone){setAuthErr("Please fill in all required fields.");return;}if(!authSuburb){setAuthErr("Pick your suburb from the list.");return;}if(authPostcode&&!/^\d{4}$/.test(authPostcode)){setAuthErr("Postcode must be 4 digits.");return;}if(authPass.length<MIN_PASSWORD){setAuthErr(`Password must be at least ${MIN_PASSWORD} characters.`);return;}setAuthErr("");setAuthLoading(true);const{data,error}=await supabase.auth.signUp({email:authEmail,password:authPass,options:{data:{name:`${authFirst} ${authLast}`,first_name:authFirst,last_name:authLast,phone:authPhone,address:authAddress.trim()?`${authAddress.trim()}, ${authSuburb} ${authState}${authPostcode?` ${authPostcode}`:""}`:"",suburb:authSuburb,state:authState,postcode:authPostcode}}});if(error)setAuthErr(error.message);else{setAuthPass("");if(data?.session)showToast("Account created!");else setAuthScreen("confirm");}setAuthLoading(false);};
  const resendConfirm=async()=>{setAuthErr("");setAuthLoading(true);const{error}=await supabase.auth.resend({type:"signup",email:authEmail});setAuthLoading(false);if(error)setAuthErr(error.message);else showToast("Email sent");};
  const sendReset=async()=>{const email=authEmail.trim();if(!/^\S+@\S+$/.test(email)){setAuthErr("Enter your email address.");return;}setAuthErr("");setAuthLoading(true);const{error}=await supabase.auth.resetPasswordForEmail(email,{redirectTo:window.location.origin});setAuthLoading(false);if(error)setAuthErr(error.message);else{if(authScreen==="resetSent")showToast("Email sent");setAuthScreen("resetSent");}};
  const closeAuth=()=>{authReturnRef.current=null;clearPending();setAuthErr("");setShowAuth(false);};
  const handleGoogleLogin=async()=>{saveOAuthReturn(authReturnRef.current||"browse");const{error}=await supabase.auth.signInWithOAuth({provider:"google",options:{redirectTo:window.location.origin}});if(error)setAuthErr(error.message);};
  const handleLogout=async()=>{await supabase.auth.signOut();setProfile(null);setCart([]);setOrder(null);setTab("browse");setView(null);setChosenSuburb(null);};
  const requireAuth=(returnTo)=>{if(!session){clearPending();authReturnRef.current=returnTo;setShowAuth(true);setAuthScreen("login");return false;}return true;};

  // ─── Helpers ──────────────────────────────────────────────────────────────
  // Errors show in red for 5s (long enough to read); other toasts in green for 2.5s.
  // A new toast replaces the old one and restarts the timer.
  const toastTimer=useRef(null);
  const showToast=(msg,kind="ok")=>{clearTimeout(toastTimer.current);setToast({msg,kind});toastTimer.current=setTimeout(()=>setToast(null),kind==="error"?5000:2500);};
  const showError=msg=>showToast(msg,"error");
  const money=v=>"$"+Number(v||0).toFixed(2);
  const canAdd=(seller,item)=>{if(seller?.orders_paused){showError("This kitchen is not currently accepting orders");return false;}if(item?.sold_out){showError(`${item.name} is sold out`);return false;}return true;};
  const addCart=(seller,item)=>{if(!canAdd(seller,item))return;if(!requireAuth("cart")){savePending(seller,item);return;}setOrder(null);setCart(p=>addLine(p,seller,item));showToast(`Added ${item.name}`);};
  const rmCart=id=>setCart(p=>p.filter(c=>c.item.id!==id));
  const updQty=(id,d)=>setCart(p=>p.map(c=>c.item.id===id?{...c,qty:Math.max(1,c.qty+d)}:c));
  const cartN=cart.reduce((a,c)=>a+c.qty,0);
  const go=v=>setView(v);const back=()=>setView(null);

  // Pop-ups (item 15): focus, Escape and Tab handling. The hooks sit above the early returns below.
  const authRef=useDialog(showAuth&&!initialLoading,closeAuth);
  // Changing screen inside the sign-in box (e.g. to Create account) moves focus to the new screen, not the page.
  const lastAuthScreen=useRef(authScreen);
  useEffect(()=>{if(lastAuthScreen.current!==authScreen){lastAuthScreen.current=authScreen;authRef.current?.focus();}},[authScreen,authRef]);
  const lbRef=useDialog(!!lightbox,()=>setLightbox(null));
  const sellersAllDist=sellers.map(sv=>{
    const dist=(chosenSuburb&&sv.lat&&sv.lng)?Math.round(getDistance(chosenSuburb.lat,chosenSuburb.lng,sv.lat,sv.lng)*10)/10:-1;
    return{...sv,dist};
  });
  const sellersWithDist=sellersAllDist.filter(sv=>sv.dist===-1||sv.dist<=radius);
  // Kitchens just beyond the slider, so Browse can say how far the next one is (Product P2).
  const sellersBeyond=sellersAllDist.filter(sv=>sv.dist>radius);
  const handleNavClick=id=>{if((id==="sell"||id==="account"||id==="cart")&&!session){requireAuth(id);return;}if(id!=="cart")setOrder(null);setTab(id);setView(null);};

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
  if(initialLoading)return<div style={{...s.page,display:"flex",alignItems:"center",justifyContent:"center"}}><div style={{textAlign:"center"}}><EmptyIcon/><div style={{marginTop:12,color:t.mut}}>Loading...</div></div></div>;

  // ━━━ NEW PASSWORD (from the reset email) ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  if(recovery&&session)return<ResetPassword s={s} email={session.user.email} onDone={()=>{setRecovery(false);showToast("Password updated");}} onCancel={handleLogout}/>;

  // ━━━ AUTH MODAL ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  const authModal=showAuth?<div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:200,display:"flex",alignItems:"center",justifyContent:"center",padding:16}} onClick={closeAuth}>
    <div ref={authRef} role="dialog" aria-modal="true" aria-label={{login:"Sign in",signup:"Create account",forgot:"Reset password"}[authScreen]||"Check your email"} tabIndex={-1} style={{outline:"none",width:"100%",maxWidth:440,maxHeight:"90vh",overflowY:"auto",borderRadius:t.r,background:t.card,boxShadow:"0 16px 48px rgba(0,0,0,0.2)",padding:24,position:"relative"}} onClick={e=>e.stopPropagation()}>
      <button aria-label="Close" onClick={closeAuth} style={{position:"absolute",top:4,right:4,width:44,height:44,display:"flex",alignItems:"center",justifyContent:"center",background:"none",border:"none",cursor:"pointer",color:t.mut,padding:0,zIndex:1}}><I d={ic.x} s={20}/></button>
      {authScreen==="login"&&<>
        <div style={{textAlign:"center",marginBottom:20}}><picture><source type="image/webp" srcSet="/logo/logo-full-soft.webp"/><img src="/logo/logo-full-soft.png" alt="HomeBaked" width={419} height={373} style={{display:"block",maxWidth:160,height:"auto",margin:"0 auto 8px"}}/></picture></div>
        <div style={{fontWeight:700,fontSize:18,marginBottom:16}}>Sign in</div>
        <div style={{marginBottom:12}}><label htmlFor="li-email" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Email</label><input id="li-email" autoComplete="email" style={s.inp} type="email" placeholder="you@example.com" value={authEmail} onChange={e=>{setAuthEmail(e.target.value);setAuthErr("");}}/></div>
        <div style={{marginBottom:16}}><label htmlFor="li-pass" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Password</label><input id="li-pass" autoComplete="current-password" style={s.inp} type="password" placeholder="••••••••" value={authPass} onChange={e=>{setAuthPass(e.target.value);setAuthErr("");}} onKeyDown={e=>e.key==="Enter"&&handleLogin()}/></div>
        {authErr&&<div role="alert" style={{padding:"10px 14px",background:"#fef2f2",borderRadius:t.rs,color:"#b91c1c",fontSize:13,marginBottom:12}}>{authErr}</div>}
        <button style={{...s.btn(true),opacity:authLoading?0.6:1}} onClick={handleLogin} disabled={authLoading}>{authLoading?"Signing in...":"Sign In"}</button>
        <div style={{display:"flex",alignItems:"center",gap:12,margin:"16px 0"}}><div style={{flex:1,height:1,background:t.bdr}}/><span style={{fontSize:12,color:t.mut}}>or</span><div style={{flex:1,height:1,background:t.bdr}}/></div>
        <button style={{...s.btn(false),display:"flex",alignItems:"center",justifyContent:"center",gap:10}} onClick={handleGoogleLogin}><GoogleIcon/> Continue with Google</button>
        <div style={{display:"flex",justifyContent:"space-between",marginTop:14,fontSize:13}}>
          <button style={{background:"none",border:"none",color:t.acc,cursor:"pointer",fontSize:13,padding:0}} onClick={()=>{setAuthScreen("signup");setAuthErr("");}}>Create account</button>
          <button style={{background:"none",border:"none",color:t.mut,cursor:"pointer",fontSize:13,padding:0}} onClick={()=>{setAuthScreen("forgot");setAuthErr("");}}>Forgot password?</button>
        </div>
      </>}
      {authScreen==="signup"&&<>
        <div style={{textAlign:"center",marginBottom:16}}><picture><source type="image/webp" srcSet="/logo/logo-full-soft.webp"/><img src="/logo/logo-full-soft.png" alt="HomeBaked" width={419} height={373} style={{display:"block",maxWidth:140,height:"auto",margin:"0 auto 4px"}}/></picture></div>
        <div style={{fontWeight:700,fontSize:18,marginBottom:16}}>Create Account</div>
        <div style={{display:"flex",gap:8,marginBottom:12}}><div style={{flex:1}}><label htmlFor="su-first" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>First name *</label><input id="su-first" autoComplete="given-name" style={s.inp} placeholder="Sarah" value={authFirst} onChange={e=>setAuthFirst(e.target.value)}/></div><div style={{flex:1}}><label htmlFor="su-last" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Last name *</label><input id="su-last" autoComplete="family-name" style={s.inp} placeholder="Smith" value={authLast} onChange={e=>setAuthLast(e.target.value)}/></div></div>
        <div style={{marginBottom:12}}><label htmlFor="su-email" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Email *</label><input id="su-email" autoComplete="email" style={s.inp} type="email" placeholder="sarah@example.com" value={authEmail} onChange={e=>setAuthEmail(e.target.value)}/></div>
        <div style={{marginBottom:12}}><label htmlFor="su-phone" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Phone *</label><input id="su-phone" autoComplete="tel" style={s.inp} type="tel" placeholder="0412 345 678" value={authPhone} onChange={e=>setAuthPhone(e.target.value)}/></div>
        {/* Owner, 16 Dec: the street address is optional at sign-up (needed later for delivery); the suburb is required. */}
        <div style={{marginBottom:12}}>{placesAvailable()
          ?<AddressPicker label="Street address (optional)" onPick={onSignupAddress} onEdit={()=>{setAuthAddress("");}} inputStyle={{...s.inp,minHeight:44}}/>
          :<><label htmlFor="su-addr" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Street address (optional)</label><input id="su-addr" style={s.inp} placeholder="12 Baker St" value={authAddress} onChange={e=>setAuthAddress(e.target.value)}/></>}</div>
        <div style={{display:"flex",gap:8,marginBottom:12}}><div style={{flex:2}}><SuburbPicker label="Suburb *" placeholder="Start typing, e.g. Subiaco" initial={authSbInit} onPick={x=>{setAuthSuburb(x.name);setAuthState(x.state);}} onEdit={()=>setAuthSuburb("")} inputStyle={{...s.inp,minHeight:44}}/></div>
          <div style={{flex:1}}><label htmlFor="su-pc" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Postcode</label><input id="su-pc" style={s.inp} inputMode="numeric" maxLength={4} placeholder="6008" value={authPostcode} onChange={e=>setAuthPostcode(e.target.value.replace(/\D/g,"").slice(0,4))}/></div></div>
        <div style={{marginBottom:16}}><label htmlFor="su-pass" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Password * (min {MIN_PASSWORD} characters)</label><input id="su-pass" autoComplete="new-password" style={s.inp} type="password" placeholder="••••••••" value={authPass} onChange={e=>setAuthPass(e.target.value)}/></div>
        {authErr&&<div role="alert" style={{padding:"10px 14px",background:"#fef2f2",borderRadius:t.rs,color:"#b91c1c",fontSize:13,marginBottom:12}}>{authErr}</div>}
        <button style={{...s.btn(true),opacity:authLoading?0.6:1}} onClick={handleSignup} disabled={authLoading}>{authLoading?"Creating...":"Create Account"}</button>
        <div style={{display:"flex",alignItems:"center",gap:12,margin:"16px 0"}}><div style={{flex:1,height:1,background:t.bdr}}/><span style={{fontSize:12,color:t.mut}}>or</span><div style={{flex:1,height:1,background:t.bdr}}/></div>
        <button style={{...s.btn(false),display:"flex",alignItems:"center",justifyContent:"center",gap:10}} onClick={handleGoogleLogin}><GoogleIcon/> Continue with Google</button>
        <button style={{background:"none",border:"none",color:t.acc,cursor:"pointer",fontSize:13,padding:0,marginTop:12}} onClick={()=>setAuthScreen("login")}>← Already have an account? Sign in</button>
      </>}
      {authScreen==="forgot"&&<>
        <div style={{fontWeight:700,fontSize:18,marginBottom:16}}>Reset Password</div>
        <label htmlFor="fp-email" style={{fontSize:13,fontWeight:600,display:"block",marginBottom:4}}>Email</label>
        <input id="fp-email" style={{...s.inp,marginBottom:12}} type="email" autoComplete="email" placeholder="you@example.com" value={authEmail} onChange={e=>{setAuthEmail(e.target.value);setAuthErr("");}} onKeyDown={e=>e.key==="Enter"&&sendReset()}/>
        {authErr&&<div role="alert" style={{padding:"10px 14px",background:"#fef2f2",borderRadius:t.rs,color:"#b91c1c",fontSize:13,marginBottom:12}}>{authErr}</div>}
        <button style={{...s.btn(true),opacity:authLoading?0.6:1}} disabled={authLoading} onClick={sendReset}>{authLoading?"Sending...":"Send Reset Link"}</button>
        <button style={{background:"none",border:"none",color:t.acc,cursor:"pointer",fontSize:13,padding:0,marginTop:12}} onClick={()=>{setAuthErr("");setAuthScreen("login");}}>← Back</button>
      </>}
      {(authScreen==="confirm"||authScreen==="resetSent")&&<div role="status">
        <div style={{fontWeight:700,fontSize:18,marginBottom:8}}>Check your email</div>
        <p style={{fontSize:14,lineHeight:1.5,margin:"0 0 8px",overflowWrap:"anywhere"}}>{authScreen==="confirm"?<>Open the link we sent to <b>{authEmail}</b> to confirm your account, then sign in.</>:<>If <b>{authEmail}</b> has an account, we've sent a link to set a new password.</>}</p>
        <p style={{fontSize:13,color:t.mut,lineHeight:1.5,margin:"0 0 16px"}}>Can't see it? Check your spam folder.</p>
        {authErr&&<div role="alert" style={{padding:"10px 14px",background:"#fef2f2",borderRadius:t.rs,color:"#b91c1c",fontSize:13,marginBottom:12}}>{authErr}</div>}
        <button style={{...s.btn(true),minHeight:44}} onClick={()=>{setAuthErr("");setAuthScreen("login");}}>Go to sign in</button>
        <button style={{...s.btn(false),minHeight:44,marginTop:8,opacity:authLoading?0.6:1}} disabled={authLoading} onClick={authScreen==="confirm"?resendConfirm:sendReset}>{authLoading?"Sending...":"Send it again"}</button>
      </div>}
    </div>
  </div>:null;

  // ━━━ LANDING PAGE ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  if(!chosenSuburb&&!session){
    return<div style={{...s.page,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"flex-start",padding:"max(24px, 6svh) 20px 24px",minHeight:"100svh",boxSizing:"border-box"}}>
      <div style={{width:"100%",maxWidth:500,textAlign:"center"}}>
        <picture><source type="image/webp" srcSet="/logo/logo-full-soft.webp"/><img src="/logo/logo-full-soft.png" alt="HomeBaked" width={419} height={373} style={{display:"block",maxWidth:240,width:"70%",height:"auto",margin:"0 auto 12px"}}/></picture>
        <div style={{fontSize:20,color:t.txt,lineHeight:1.5,marginBottom:22,padding:"0 10px",fontWeight:500,fontFamily:"'Playfair Display',Georgia,serif",fontStyle:"italic"}}>Discover homemade <span style={{color:t.pri,fontWeight:600}}>cakes</span>, <span style={{color:t.pri,fontWeight:600}}>biscuits</span>, <span style={{color:t.pri,fontWeight:600}}>preserves</span> and <span style={{color:t.pri,fontWeight:600}}>sweets</span> from bakers in your neighbourhood.</div>
        <div style={{position:"relative",maxWidth:400,margin:"0 auto",textAlign:"left"}}>
          <SuburbPicker label="Your suburb" hideLabel placeholder="Enter your suburb..." onPick={pickSuburb} icon={<I d={ic.loc} s={20} c={t.acc}/>}
            inputStyle={{...s.inp,fontSize:16,padding:"16px 16px 16px 44px",borderRadius:14,boxShadow:"0 2px 8px rgba(0,0,0,0.08)",minHeight:52}}/>
          <button onClick={useMyLocation} style={{display:"flex",alignItems:"center",gap:8,margin:"12px auto 0",background:"none",border:"none",cursor:"pointer",color:t.acc,fontSize:14,fontWeight:500,padding:4,minHeight:44}}>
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
  const browseSearchBar=<div style={{padding:`0 ${s.px}px`,marginBottom:10}}>
    <SuburbPicker label="Search suburb" hideLabel placeholder="Search suburb..." onPick={pickSuburb} inputRef={searchRef} onFocus={()=>setLocOpen(true)}
      near={chosenSuburb} state={chosenSuburb?.state||null} icon={<I d={ic.loc} s={16}/>} inputStyle={{...s.inp,paddingLeft:38,minHeight:44}}/>
  {locOpen&&<div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",marginTop:8}}><button type="button" onClick={useMyLocation} style={{...s.btnS(false),minHeight:44,display:"flex",alignItems:"center",gap:6}}><I d={ic.loc} s={14} c={t.acc}/> Use current location</button><button type="button" onClick={closeLoc} style={{...s.btnS(false),minHeight:44}}>Done</button></div>}
  {placeErr&&<div role="alert" style={{fontSize:12,color:"#b91c1c",marginTop:6}}>{placeErr}</div>}
  <div role="status" aria-live="polite" style={{fontSize:13,color:t.mut,marginTop:locMsg?8:0}}>{locMsg}</div>
  {chosenSuburb?.auto&&!locMsg&&<div data-testid="first-visit" style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",marginTop:8,padding:"8px 12px",background:t.card,border:`1px solid ${t.bdr}`,borderRadius:t.rs,fontSize:13}}>
    <span style={{flex:"1 1 160px"}}>Showing bakers near Perth.</span>
    <button type="button" onClick={useMyLocation} style={{...s.btnS(false),minHeight:44}}>Use my location</button>
    <button type="button" onClick={()=>{setLocOpen(true);searchRef.current?.focus();}} style={{...s.btnS(false),minHeight:44}}>Choose suburb</button>
    <button type="button" aria-label="Dismiss" onClick={()=>setChosenSuburb(c=>c&&{...c,auto:false})} style={{background:"none",border:"none",cursor:"pointer",color:t.mut,fontSize:18,minWidth:44,minHeight:44}}>×</button>
  </div>}
  </div>;

  // ─── Lightbox ──────────────────────────────────────────────────────────────
  const openLightbox=(images,index)=>setLightbox({images,index});
  const closeLightbox=()=>setLightbox(null);
  const lbPrev=()=>setLightbox(p=>p?{...p,index:(p.index-1+p.images.length)%p.images.length}:null);
  const lbNext=()=>setLightbox(p=>p?{...p,index:(p.index+1)%p.images.length}:null);
  const lbGo=(i)=>setLightbox(p=>p?{...p,index:i}:null);

  const mobileHeader=bp.mobile?<div style={{padding:"12px 16px 8px"}}><div style={{display:"flex",alignItems:"center",justifyContent:"space-between"}}><div style={{display:"flex",alignItems:"center",gap:10}}><picture><source type="image/webp" srcSet="/logo/logo-hb-soft-2x.webp 2x, /logo/logo-hb-soft-3x.webp 3x"/><img src="/logo/logo-hb-soft-2x.png" srcSet="/logo/logo-hb-soft-2x.png 2x, /logo/logo-hb-soft-3x.png 3x" width={45} height={32} alt="" style={{display:"block",width:45,height:32}}/></picture><div><div style={{fontSize:18,fontWeight:800,lineHeight:1.15}}><span style={{color:t.pri}}>Home</span>Baked</div><button onClick={()=>changeLocation()} style={{fontSize:12,color:t.acc,background:"none",border:"none",cursor:"pointer",padding:0,minHeight:44,margin:"-12px 0 -14px",display:"flex",alignItems:"center",gap:4}}><I d={ic.loc} s={12} c={t.acc}/> {chosenSuburb?(chosenSuburb.near?`Near ${chosenSuburb.name}`:chosenSuburb.name):"Perth"} · {radius}km <span style={{color:"#57534e",textDecoration:"underline",marginLeft:2}}>Change</span></button></div></div>
    {session?<button type="button" aria-label="Open your account" style={{width:44,height:44,margin:"-6px -6px -6px 0",padding:0,border:"none",background:"none",color:"inherit",fontFamily:"inherit",display:"flex",alignItems:"center",justifyContent:"center",cursor:"pointer"}} onClick={()=>{setTab("account");setView(null);}}><span style={{width:32,height:32,borderRadius:10,background:t.priL,display:"flex",alignItems:"center",justifyContent:"center",fontSize:14}}>{profile?.first_name?.[0]||"?"}</span></button>:<button onClick={()=>setShowAuth(true)} style={{...s.btnO(),fontSize:12}}>Sign in</button>}
  </div></div>:null;

  // ─── Browse Header ────────────────────────────────────────────────────────
  const browseHeader=<>
    {mobileHeader}
    {!bp.mobile&&<div style={{padding:"0 0 8px",display:"flex",justifyContent:"space-between",alignItems:"center"}}><div style={{fontSize:13,color:t.mut,display:"flex",alignItems:"center",gap:6}}><I d={ic.loc} s={14} c={t.acc}/> Showing bakers within {radius}km of <strong style={{color:t.txt}}>{chosenSuburb?.fullAddress||chosenSuburb?.name||"Perth"}</strong></div><button onClick={()=>changeLocation()} style={{...s.btnS(false),fontSize:12}}>Change location</button></div>}
  </>;

  // ─── Context for the screens (item 16) ───────────────────────────────────
  const changeLocation=()=>{if(!session&&!chosenSuburb)return;locFrom.current=tab;setTab("browse");setView(null);setLocOpen(true);setTimeout(()=>{searchRef.current?.focus();searchRef.current?.scrollIntoView?.({block:"center"});},50);};
  const ctx={pickSuburb,addCart,addMenuItem,back,bp,cart,catF,changeLocation,chosenSuburb,suburbCoords,go,handleLogout,handleNavClick,loadMyMenu,loadProfile,loadSellers,mobileHeader,money,navItems,onboardStep,openLightbox,order,placeOrder,profile,radius,rmCart,s,saveProfile,sellForm,sellersBeyond,sellersError,sellersLoading,sellersWithDist,session,setCart,setCatF,setOnboardStep,setOrder,setSellForm,setRadius,setShowAuth,setSort,setTab,setView,showError,showToast,sort,tab,toast,updQty,view};

  // ━━━ COMPLETE PROFILE ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // (After the landing page check: that one needs no session, this one needs a session.)
  if(session&&profileIncomplete)return<AppCtx.Provider value={ctx}><CompleteProfile/></AppCtx.Provider>;

  // The open shop, from the latest list; the copy it was opened with covers a reload in between.
  const shop=view?.type==="seller"?sellersAllDist.find(x=>x.id===view.id)||(sellersLoading||sellersError?view.data:null):null;

  // ━━━ RENDER ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  return<AppCtx.Provider value={ctx}><div style={s.page}>
    <SkStyle/>
    {ToastEl}{authModal}
    {lightbox&&<div ref={lbRef} role="dialog" aria-modal="true" aria-label="Photo" tabIndex={-1} onKeyDown={e=>{if(e.key==="ArrowLeft")lbPrev();else if(e.key==="ArrowRight")lbNext();}} style={{outline:"none",position:"fixed",inset:0,background:"rgba(0,0,0,0.9)",zIndex:300,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center"}} onClick={closeLightbox}>
      <button aria-label="Close photo" onClick={closeLightbox} style={{position:"absolute",top:16,right:16,background:"rgba(255,255,255,0.15)",border:"none",cursor:"pointer",width:40,height:40,borderRadius:20,display:"flex",alignItems:"center",justifyContent:"center",zIndex:2}}><I d={ic.x} s={22} c="#fff"/></button>
      <div style={{position:"absolute",top:20,left:"50%",transform:"translateX(-50%)",color:"rgba(255,255,255,0.7)",fontSize:14,fontWeight:500}}>{lightbox.index+1} / {lightbox.images.length}</div>
      {lightbox.images.length>1&&<button aria-label="Previous photo" onClick={e=>{e.stopPropagation();lbPrev();}} style={{position:"absolute",left:12,top:"50%",transform:"translateY(-50%)",background:"rgba(255,255,255,0.15)",border:"none",cursor:"pointer",width:44,height:44,borderRadius:22,display:"flex",alignItems:"center",justifyContent:"center",zIndex:2}}><I d={ic.back} s={22} c="#fff"/></button>}
      {lightbox.images.length>1&&<button aria-label="Next photo" onClick={e=>{e.stopPropagation();lbNext();}} style={{position:"absolute",right:12,top:"50%",transform:"translateY(-50%)",background:"rgba(255,255,255,0.15)",border:"none",cursor:"pointer",width:44,height:44,borderRadius:22,display:"flex",alignItems:"center",justifyContent:"center",zIndex:2}}><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M12 5l7 7-7 7"/></svg></button>}
      <img src={lightbox.images[lightbox.index].image_url} alt={lightbox.images[lightbox.index].caption||""} style={{maxWidth:"90vw",maxHeight:"80vh",objectFit:"contain",borderRadius:8}} onClick={e=>e.stopPropagation()}/>
      {lightbox.images[lightbox.index].caption&&<div style={{color:"#fff",fontSize:15,marginTop:12,textAlign:"center",padding:"0 20px",maxWidth:500,lineHeight:1.5}}>{lightbox.images[lightbox.index].caption}</div>}
      {lightbox.images.length>1&&lightbox.images.length<=12&&<div style={{display:"flex",gap:6,marginTop:16}}>{lightbox.images.map((_,i)=><button key={i} aria-label={`Photo ${i+1}`} onClick={e=>{e.stopPropagation();lbGo(i);}} style={{width:8,height:8,borderRadius:4,border:"none",cursor:"pointer",background:i===lightbox.index?"#fff":"rgba(255,255,255,0.3)"}}/>)}</div>}
    </div>}
    <NavBar/>
    <div style={s.shell}>
      {view?.type==="admin"&&session?<Suspense fallback={<div style={{padding:16,color:t.mut}}>Loading…</div>}><Admin/></Suspense>
        :view?.type==="seller"?(shop?<SellerPage x={shop}/>:<>{mobileHeader}<div style={{textAlign:"center",padding:"60px 20px",color:t.mut}}><EmptyIcon d={ic.store}/>{sellersLoading?<div>Loading shop…</div>:<><div role={sellersError?"alert":"status"} style={{fontWeight:600,color:t.txt,marginBottom:14}}>{sellersError?"Couldn't load this shop. Check your connection.":"This shop isn't available right now."}</div>{sellersError?<button type="button" style={s.btnOutline} onClick={loadSellers}>Try again</button>:<button type="button" style={s.btnOutline} onClick={back}>Browse bakers</button>}</>}</div></>)
        :tab==="browse"?<>{browseHeader}{browseSearchBar}<Browse/></>
        :tab==="cart"?<Cart/>
        :!session?null
        :tab==="account"?<Account/>
        :<Sell/>}
    </div>
  </div></AppCtx.Provider>;
}
