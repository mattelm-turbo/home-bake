import { useContext, useEffect, useRef, useState } from "react";
import { AppCtx } from "../appContext.js";
import { notify } from "../lib/email.js";
import { nextStatuses, reportIssue, resolveDispute, updateOrderStatus } from "../lib/orders.js";
import { dueBadge, fmtDate, fulfilLine, sortSellerOrders, stateTimezone, todayIn } from "../lib/timing.js";
import { supabase } from "../supabaseClient";
import { badgeSrc } from "../lib/badges.js";
import { COMPLETED_PAGE_SIZE, ic, t } from "../theme.js";
import { ATTRIBUTION } from "../lib/suburbs.js";
import { SuburbPicker } from "./SuburbPicker.jsx";
import { TipSheet } from "./TipSheet.jsx";
import { IssuePhotoPicker, IssuePhotos } from "./IssuePhotos.jsx";
import { fmtDeadline, reportWindow } from "../lib/issues.js";
import { I, OrderCardSkeleton, Food, EmptyIcon, StatusPill } from "../ui.jsx";
import { mapsUrl, telUrl } from "../lib/address.js";

// Batch 2, 3(d): orders, messages and disputes outlive a deleted account, with the user link null.
const DELETED="Deleted user";
// Tier-reached messages from HomeBaked show the tier medal (tiers spec C12).
const tierInMessage=body=>(/You've reached (Bronze|Silver|Gold|Diamond) baker/.exec(body||"")||[])[1];
const partyName=(o,role)=>o[`${role}_id`]?(o[role]?.name||(role==="seller"?"Seller":"Buyer")):DELETED;
const DELETION_CONFIRM="Request account deletion? We'll delete your account and your data within 30 days.\n\nYour shop is hidden straight away. You can still finish your open orders until then; any still open are cancelled when we delete your account. Past orders stay with the other person, shown as \"Deleted user\".";

export const Account=()=>{const {bp,suburbCoords,handleLogout,loadProfile,loadSellers,mobileHeader,money,profile,s,session,setTab,setView,showError,showToast}=useContext(AppCtx);
    const[acctTab,setAcctTab]=useState("menu");
    // Admin entry: shown only to listed admins (am_i_admin, about the caller only). Admin
    // itself still needs the authenticator code and is_admin() before showing anything.
    const[amAdmin,setAmAdmin]=useState(false);
    useEffect(()=>{let live=true;Promise.resolve(supabase.rpc("am_i_admin")).then(({data})=>{if(live)setAmAdmin(data===true);}).catch(()=>{});return()=>{live=false;};},[session?.user?.id]);
    const[completedOpen,setCompletedOpen]=useState(false);
    const[completedPage,setCompletedPage]=useState(0);
    const[orders,setOrders]=useState([]);
    const[ordersLoading,setOrdersLoading]=useState(true);const[ordersError,setOrdersError]=useState(false);
    const[messages,setMessages]=useState([]);
    const[msgInput,setMsgInput]=useState("");
    const[activeOrder,setActiveOrder]=useState(null);
    // Each chat starts empty, and a slow answer for a chat that has been left is ignored.
    const[msgState,setMsgState]=useState("loading");const msgReq=useRef(0);
    const[sending,setSending]=useState(false);const[statusBusy,setStatusBusy]=useState(null);
    const openChat=o=>{msgReq.current++;setMessages([]);setMsgState("loading");setMsgInput("");setActiveOrder(o);};
    const closeChat=()=>{msgReq.current++;setActiveOrder(null);};
    const[editingProfile,setEditingProfile]=useState(false);
    const[epFirst,setEpFirst]=useState(profile?.first_name||"");
    const[epLast,setEpLast]=useState(profile?.last_name||"");
    const[epPhone,setEpPhone]=useState(profile?.phone||"");
    const[epAddress,setEpAddress]=useState(profile?.address||"");
    const[epSuburb,setEpSuburb]=useState(profile?.suburb||"");
    const[epState,setEpState]=useState(profile?.state||"WA");
    const[epPostcode,setEpPostcode]=useState(profile?.postcode||"");
    const[epSaving,setEpSaving]=useState(false);
    const[unreadCount,setUnreadCount]=useState(0);
    const[reportingOrder,setReportingOrder]=useState(null);
    const[disputeReason,setDisputeReason]=useState("");
    const[disputeDesc,setDisputeDesc]=useState("");
    const[disputeSubmitting,setDisputeSubmitting]=useState(false);
    const[disputePhotos,setDisputePhotos]=useState([]);
    const closeReport=()=>{disputePhotos.forEach(p=>URL.revokeObjectURL(p.url));setDisputePhotos([]);setReportingOrder(null);setDisputeReason("");setDisputeDesc("");};
    // Reports still open, by order. Row access shows people only their own.
    const[openIssues,setOpenIssues]=useState({});
    const loadIssues=async()=>{const{data}=await supabase.from("disputes").select("order_id,reason,description,photos,created_at").eq("status","open");if(data)setOpenIssues(Object.fromEntries(data.map(d=>[d.order_id,d])));};
    const[notifPrefs,setNotifPrefs]=useState(null);
    const[notifSaving,setNotifSaving]=useState(false);
    const[reviewingOrder,setReviewingOrder]=useState(null);
    const[reviewRating,setReviewRating]=useState(0);
    const[reviewComment,setReviewComment]=useState("");
    const[reviewSubmitting,setReviewSubmitting]=useState(false);
    const[reviewedOrderIds,setReviewedOrderIds]=useState([]);
    const msgEndRef=useRef(null);
    // Tips (F9): one per order. Row access shows a baker only paid tips.
    const[tips,setTips]=useState([]);const[tipOrder,setTipOrder]=useState(null);
    const loadTips=async()=>{const{data}=await supabase.from("tips").select("id,order_id,buyer_id,amount_cents,net_cents,status").in("status",["pending","paid","refunded"]);if(data)setTips(data);return data;};
    const tipFor=o=>tips.find(x=>x.order_id===o.id&&x.status!=="pending");
    const canTip=o=>o.buyer_id===session.user.id&&o.status==="completed"&&!!o.seller_id&&!!o.seller?.tips_enabled&&!tipFor(o);
    // Back from Stripe's page: Stripe tells our server about the payment, usually within seconds.
    useEffect(()=>{const back=new URLSearchParams(window.location.search).get("tip");let live=true,timer;
      const check=async left=>{const rows=await loadTips();if(!live||back!=="thanks")return;
        if(rows?.some(x=>x.status==="pending"&&x.buyer_id===session.user.id)&&left>0)timer=setTimeout(()=>check(left-1),2000);};
      check(8);
      if(back){window.history.replaceState(null,"",window.location.pathname);setCompletedOpen(true);showToast(back==="thanks"?"Thanks! Your tip is on its way to your baker.":"No tip was sent.");}
      return()=>{live=false;clearTimeout(timer);};
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when Account opens.
    },[]);

    // Batch 28-37, item 3: the user's own deletion request (null = none, undefined = loading).
    const[delReq,setDelReq]=useState(undefined);
    const[delBusy,setDelBusy]=useState(false);
    const loadDelReq=async()=>{const{data,error}=await supabase.rpc("my_account_deletion_request");setDelReq(error?null:(data||null));};
    const fmtDay=d=>new Date(d).toLocaleDateString("en-AU",{day:"numeric",month:"long",year:"numeric"});
    const deleteBy=d=>new Date(new Date(d).getTime()+30*24*60*60*1000);
    const requestDeletion=async()=>{if(!window.confirm(DELETION_CONFIRM))return;setDelBusy(true);const{data,error}=await supabase.rpc("request_account_deletion");setDelBusy(false);if(error){showError(error.code==="54000"?"Too many requests today — please try again tomorrow":"Couldn't send your request — please try again");return;}setDelReq(data||new Date().toISOString());notify(supabase,"account_deletion",{});showToast("Request received — we'll delete your account within 30 days");};
    const cancelDeletion=async()=>{if(!window.confirm("Cancel your account deletion request? Your account will stay open."))return;setDelBusy(true);const{error}=await supabase.rpc("cancel_account_deletion");setDelBusy(false);if(error){showError("Couldn't cancel your request — please try again");return;}setDelReq(null);notify(supabase,"account_deletion_cancelled",{});showToast("Deletion request cancelled");};
    // eslint-disable-next-line react-hooks/exhaustive-deps -- unchanged since before item 16; the linter only sees it now that this is a module-level component. Effects run after render, when the loaders exist.
    useEffect(()=>{loadOrders();loadUnread();loadNotifPrefs();loadDelReq();loadTeam();},[]);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- unchanged since before item 16; the linter only sees it now that this is a module-level component. Effects run after render, when the loaders exist.
    useEffect(()=>{if(activeOrder)loadMessages(activeOrder.id);},[activeOrder]);
    // An open chat checks for new messages every 8 seconds while it's on screen (item 16).
    const messagesRef=useRef([]);useEffect(()=>{messagesRef.current=messages;},[messages]);
    const activeId=activeOrder?.id;
    useEffect(()=>{if(!activeId)return;const check=()=>{if(document.visibilityState==="visible")loadMessages(activeId,true);};
      const timer=setInterval(check,8000);document.addEventListener("visibilitychange",check);
      return()=>{clearInterval(timer);document.removeEventListener("visibilitychange",check);};
    // eslint-disable-next-line react-hooks/exhaustive-deps -- restarts only when a different chat opens.
    },[activeId]);
    useEffect(()=>{msgEndRef.current?.scrollIntoView({behavior:"smooth"});},[messages]);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- unchanged since before item 16; the linter only sees it now that this is a module-level component. Effects run after render, when the loaders exist.
    useEffect(()=>{if(orders.length)loadReviewedOrders();},[orders]);

    const loadReviewedOrders=async()=>{
      const orderIds=orders.filter(o=>o.buyer_id===session.user.id).map(o=>o.id);
      if(!orderIds.length)return;
      const{data}=await supabase.from("reviews").select("order_id").in("order_id",orderIds);
      setReviewedOrderIds((data||[]).map(r=>r.order_id));
    };

    const loadOrders=async()=>{
      loadIssues();
      const{data,error}=await supabase.from("orders").select(`*,report_deadline,order_items(*),contact:order_contacts(*),buyer:profiles!orders_buyer_id_fkey(name,suburb),seller:profiles!orders_seller_id_fkey(name,suburb,avatar_emoji,shop_image_url,tips_enabled)`).or(`buyer_id.eq.${session.user.id},seller_id.eq.${session.user.id}`).order("created_at",{ascending:false});
      setOrdersError(!!error);if(!error)setOrders(data||[]);
      setOrdersLoading(false);
    };
    const retryOrders=<div role="alert" style={{textAlign:"center",padding:16,fontSize:13,color:"#b91c1c"}}>Couldn't load your orders. <button type="button" onClick={()=>{setOrdersLoading(true);loadOrders();}} style={{...s.btnS(false),minHeight:44,marginLeft:6}}>Try again</button></div>;
    // `quiet` is the check for new messages while a chat is open: it changes nothing unless something is new.
    const loadMessages=async(orderId,quiet=false)=>{
      const req=++msgReq.current;
      const{data,error}=await supabase.from("messages").select("*").eq("order_id",orderId).order("created_at",{ascending:true});
      if(req!==msgReq.current)return;
      if(error){if(!quiet)setMsgState("error");return;}
      setMsgState("ok");
      if(quiet&&data.length===messagesRef.current.length)return;
      setMessages(data||[]);
      await supabase.from("messages").update({read:true}).eq("order_id",orderId).eq("receiver_id",session.user.id).eq("read",false);
      loadUnread();
    };
    // Messages from HomeBaked that belong to no order (e.g. "You've reached Silver baker").
    const[teamMsgs,setTeamMsgs]=useState([]);const[teamOpen,setTeamOpen]=useState(false);
    const loadTeam=async()=>{const{data}=await supabase.from("messages").select("*").is("order_id",null).eq("receiver_id",session.user.id).order("created_at",{ascending:true});setTeamMsgs(data||[]);};
    const openTeam=async()=>{setTeamOpen(true);if(teamMsgs.some(m=>!m.read)){await supabase.from("messages").update({read:true}).is("order_id",null).eq("receiver_id",session.user.id).eq("read",false);setTeamMsgs(ms=>ms.map(m=>({...m,read:true})));loadUnread();}};
    const loadUnread=async()=>{
      const{count}=await supabase.from("messages").select("*",{count:"exact",head:true}).eq("receiver_id",session.user.id).eq("read",false);
      setUnreadCount(count||0);
    };
    const loadNotifPrefs=async()=>{
      const{data}=await supabase.from("notification_prefs").select("*").eq("id",session.user.id).single();
      if(data)setNotifPrefs(data);
      else{await supabase.from("notification_prefs").insert({id:session.user.id});setNotifPrefs({email_new_order:true,email_order_update:true,email_new_message:true,email_dispute:true,email_marketing:false});}
    };
    const updateNotifPref=async(key,value)=>{
      setNotifPrefs(p=>({...p,[key]:value}));setNotifSaving(true);
      const{error}=await supabase.from("notification_prefs").update({[key]:value,updated_at:new Date().toISOString()}).eq("id",session.user.id);
      setNotifSaving(false);
      if(error){setNotifPrefs(p=>({...p,[key]:!value}));showError("Couldn't save — please try again");}
    };
    const sendMessage=async()=>{
      if(!msgInput.trim()||!activeOrder||sending)return;
      setSending(true);
      const receiverId=activeOrder.buyer_id===session.user.id?activeOrder.seller_id:activeOrder.buyer_id;
      const{data:sent,error:sendErr}=await supabase.from("messages").insert({order_id:activeOrder.id,sender_id:session.user.id,receiver_id:receiverId,body:msgInput.trim()}).select("id").single();
      setSending(false);
      if(sendErr){showError("Couldn't send your message — please try again");return;}
      // Email the recipient (the email function checks their notification settings)
      notify(supabase,"new_message",{message_id:sent.id});
      setMsgInput("");loadMessages(activeOrder.id);
    };

    // ─── Review Form View ───────────────────────────────────────────────
    if(reviewingOrder){
      return<>{mobileHeader}<div style={s.hdr}><button aria-label="Back" style={s.bck} onClick={()=>{setReviewingOrder(null);setReviewRating(0);setReviewComment("");}}><I d={ic.back}/></button><span style={s.hdrT}>Leave a Review</span></div>
        <div style={{...s.sec,maxWidth:500,margin:"0 auto"}}>
          <div style={s.panel}>
            <div style={{fontSize:13,color:t.mut}}>Order from <strong>{reviewingOrder.seller?.name}</strong></div>
            <div style={{fontSize:12,color:t.mut,marginTop:2}}>{reviewingOrder.order_items?.map(oi=>`${oi.quantity}x ${oi.item_name}`).join(", ")}</div>
          </div>
          <div style={s.panel}>
            <div style={{fontWeight:600,fontSize:15,marginBottom:16}}>How was your experience?</div>
            <div style={{marginBottom:20}}>
              <div style={{fontSize:13,color:t.mut,marginBottom:8}}>Rating *</div>
              <div style={{display:"flex",gap:8}}>
                {[1,2,3,4,5].map(n=><button key={n} aria-label={`${n} star${n>1?"s":""}`} aria-pressed={reviewRating===n} onClick={()=>setReviewRating(n)} style={{width:48,height:48,borderRadius:12,border:reviewRating>=n?`2px solid #f59e0b`:`1.5px solid ${t.bdr}`,background:reviewRating>=n?"#fef3c7":t.card,fontSize:24,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center"}}>★</button>)}
              </div>
              {reviewRating>0&&<div style={{fontSize:12,color:t.mut,marginTop:8}}>{["","Terrible","Poor","OK","Good","Excellent!"][reviewRating]}</div>}
            </div>
            <div>
              <div style={{fontSize:13,color:t.mut,marginBottom:6}}>Comment (optional)</div>
              <textarea style={{...s.ta,minHeight:100}} placeholder="Tell others about your experience..." value={reviewComment} onChange={e=>setReviewComment(e.target.value)}/>
            </div>
          </div>
          <button style={{...s.btn(true),opacity:(reviewRating>0&&!reviewSubmitting)?1:0.5}} disabled={reviewRating===0||reviewSubmitting} onClick={async()=>{
            setReviewSubmitting(true);
            const{error}=await supabase.from("reviews").insert({order_id:reviewingOrder.id,buyer_id:session.user.id,seller_id:reviewingOrder.seller_id,rating:reviewRating,comment:reviewComment.trim()||null});
            if(error){showError("Error submitting review");setReviewSubmitting(false);return;}
            await loadSellers();
            setReviewedOrderIds(p=>[...p,reviewingOrder.id]);
            setReviewSubmitting(false);setReviewingOrder(null);setReviewRating(0);setReviewComment("");
            showToast("Review submitted!");
            if(reviewRating>=4&&canTip(reviewingOrder))setTipOrder(reviewingOrder);
          }}>{reviewSubmitting?"Submitting...":"Submit Review"}</button>
        </div>
      </>;
    }

    // ─── Report Issue View ──────────────────────────────────────────────
    if(reportingOrder){
      const reasons=[{id:"wrong_item",label:"Wrong item received",icon:"bag"},{id:"quality_issue",label:"Quality not as described",icon:"thumbDown"},{id:"damaged",label:"Item arrived damaged",icon:"broken"},{id:"not_received",label:"Never received my order",icon:"xCircle"},{id:"other",label:"Other issue",icon:"help"}];
      return<>{mobileHeader}<div style={s.hdr}><button aria-label="Back" style={s.bck} onClick={closeReport}><I d={ic.back}/></button><span style={s.hdrT}>Report a problem</span></div>
        <div style={{...s.sec,maxWidth:500,margin:"0 auto"}}>
          <div style={s.panel}>
            <div style={{fontSize:13,color:t.mut}}>Order #{reportingOrder.id.slice(0,8)} · {reportingOrder.seller?.name} · {money(reportingOrder.total)}</div>
            <div style={{fontSize:12,color:t.mut,marginTop:2}}>{reportingOrder.order_items?.map(oi=>`${oi.quantity}x ${oi.item_name}`).join(", ")}</div>
          </div>
          <div style={{fontWeight:600,fontSize:14,marginBottom:10}}>What went wrong?</div>
          <div style={{display:"flex",flexDirection:"column",gap:8,marginBottom:16}}>
            {reasons.map(r=><button key={r.id} onClick={()=>setDisputeReason(r.id)} style={{display:"flex",alignItems:"center",gap:12,padding:"14px 16px",borderRadius:t.rs,border:disputeReason===r.id?`2px solid ${t.pri}`:`1.5px solid ${t.bdr}`,background:disputeReason===r.id?t.priL:t.card,cursor:"pointer",textAlign:"left"}}>
              <span aria-hidden="true" style={{display:"flex",color:"#44403c"}}><I d={ic[r.icon]} s={20}/></span>
              <span style={{fontSize:14,fontWeight:disputeReason===r.id?600:400,color:disputeReason===r.id?t.pri:t.txt}}>{r.label}</span>
            </button>)}
          </div>
          <div style={{marginBottom:16}}>
            <label htmlFor="issue-text" style={{fontSize:13,fontWeight:600,display:"block",marginBottom:4}}>Tell us more *</label>
            <textarea id="issue-text" maxLength={1000} style={{...s.ta,minHeight:100}} placeholder="Please describe the issue in detail." value={disputeDesc} onChange={e=>setDisputeDesc(e.target.value)}/>
          </div>
          <IssuePhotoPicker photos={disputePhotos} setPhotos={setDisputePhotos} onError={showError} s={s}/>
          <div style={{...s.tip,background:"#eff6ff",color:"#1e40af",marginBottom:16}}>When you submit, the seller will be notified and given a chance to resolve the issue.</div>
          <button style={{...s.btn(true),opacity:(disputeReason&&disputeDesc.trim()&&!disputeSubmitting)?1:0.5}} disabled={!disputeReason||!disputeDesc.trim()||disputeSubmitting} onClick={async()=>{
            setDisputeSubmitting(true);
            const{ok,message}=await reportIssue(supabase,{order:reportingOrder,buyerId:session.user.id,reason:disputeReason,description:disputeDesc,photos:disputePhotos.map(p=>p.blob)});
            setDisputeSubmitting(false);
            if(!ok){showError(message||"Couldn't report the issue — please try again");return;}
            closeReport();
            loadOrders();showToast("Issue reported — the seller has been notified");
          }}>{disputeSubmitting?"Submitting...":"Submit Report"}</button>
        </div>
      </>;
    }

    // ─── Message Thread View ────────────────────────────────────────────
    if(teamOpen){
      return<>{mobileHeader}<div style={s.hdr}><button aria-label="Back" style={s.bck} onClick={()=>setTeamOpen(false)}><I d={ic.back}/></button><span style={s.hdrT}>Messages from HomeBaked</span></div>
        <div style={{...s.sec,maxWidth:600,margin:"0 auto"}}>
          {teamMsgs.map(m=>{const tier=tierInMessage(m.body);return<div key={m.id} style={{padding:"12px 14px",borderRadius:16,borderBottomLeftRadius:4,background:"#fef3c7",border:"1px solid #f59e0b",color:t.txt,fontSize:14,lineHeight:1.5,marginBottom:10,maxWidth:480}}>
            <div style={{fontSize:12,fontWeight:700,marginBottom:4,color:"#92400e"}}>HomeBaked</div>
            {tier&&<div style={{position:"relative",width:"100%",maxWidth:360,aspectRatio:"2 / 1",margin:"0 auto 8px",background:"url(/badges/tier-reached-banner.png) center / contain no-repeat"}}>
              <img src={badgeSrc(tier.toLowerCase())} alt={`${tier} baker medal`} width={96} height={96} style={{position:"absolute",left:"50%",top:"48%",transform:"translate(-50%,-50%)"}}/>
            </div>}
            <div style={{overflowWrap:"anywhere"}}>{m.body}</div>
            <div style={{fontSize:10,marginTop:4,opacity:0.7}}>{new Date(m.created_at).toLocaleString("en-AU",{hour:"numeric",minute:"2-digit",day:"numeric",month:"short"})}</div>
          </div>;})}
          <div style={{fontSize:12,color:t.mut,marginTop:4}}>You can't reply here.</div>
        </div></>;
    }
    if(activeOrder){
      const isBuyer=activeOrder.buyer_id===session.user.id;
      const otherParty=isBuyer?activeOrder.seller:activeOrder.buyer;
      const otherGone=!(isBuyer?activeOrder.seller_id:activeOrder.buyer_id);
      return<>{mobileHeader}<div style={s.hdr}><button aria-label="Back" style={s.bck} onClick={closeChat}><I d={ic.back}/></button><span style={s.hdrT}>Chat with {otherGone?DELETED:(otherParty?.name||(isBuyer?"Seller":"Buyer"))}</span></div>
        <div style={{...s.sec,maxWidth:600,margin:"0 auto"}}>
          <div style={{...s.card,padding:12,marginBottom:12}}>{fulfilLine(activeOrder)&&<div style={{fontSize:14,fontWeight:600,marginBottom:4}}>{fulfilLine(activeOrder)}</div>}<div style={{fontSize:12,color:t.mut}}>Order #{activeOrder.id.slice(0,8)} · <span style={{display:"inline-flex",alignItems:"center",gap:4,verticalAlign:"middle"}}><I d={activeOrder.method==="pickup"?ic.bag:ic.truck} s={13}/>{activeOrder.method==="pickup"?"Pickup":"Delivery"}</span> · {money(activeOrder.total)}</div>{activeOrder.notes&&<div style={{fontSize:13,marginTop:6,whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}><b>Notes:</b> {activeOrder.notes}</div>}</div>
          <div style={{minHeight:300,maxHeight:400,overflowY:"auto",marginBottom:12,padding:4}}>
            {msgState==="loading"&&messages.length===0&&<div style={{textAlign:"center",padding:40,color:t.mut,fontSize:13}}>Loading messages…</div>}
            {msgState==="error"&&<div role="alert" style={{textAlign:"center",padding:16,color:"#b91c1c",fontSize:13}}>Couldn't load the messages. <button type="button" onClick={()=>{setMsgState("loading");loadMessages(activeOrder.id);}} style={{...s.btnS(false),minHeight:44,marginLeft:6}}>Try again</button></div>}
            {msgState==="ok"&&messages.length===0&&<div style={{textAlign:"center",padding:40,color:t.mut}}><EmptyIcon d={ic.msg}/><div style={{fontSize:13}}>No messages yet. Start the conversation!</div></div>}
            {messages.map(m=>{const team=!!m.from_admin;const mine=!team&&m.sender_id===session.user.id;return<div key={m.id} style={{display:"flex",justifyContent:mine?"flex-end":"flex-start",marginBottom:8}}>
              <div style={{maxWidth:"75%",padding:"10px 14px",borderRadius:16,borderBottomRightRadius:mine?4:16,borderBottomLeftRadius:mine?16:4,background:mine?t.pri:team?"#fef3c7":"#e7e5e4",border:team?"1px solid #f59e0b":"none",color:mine?"#fff":t.txt,fontSize:14,lineHeight:1.5}}>
                {team&&<div style={{fontSize:12,fontWeight:700,marginBottom:2,color:"#92400e"}}>HomeBaked</div>}
                {m.body}
                <div style={{fontSize:10,marginTop:4,opacity:0.7,textAlign:mine?"right":"left"}}>{new Date(m.created_at).toLocaleString("en-AU",{hour:"numeric",minute:"2-digit",day:"numeric",month:"short"})}</div>
              </div>
            </div>;})}
            <div ref={msgEndRef}/>
          </div>
          {otherGone?<div style={{fontSize:13,color:t.mut,textAlign:"center",padding:12}}>This person has deleted their account, so you can't message them.</div>:<div style={{display:"flex",gap:8}}>
            <input style={{...s.inp,flex:1}} placeholder="Type a message..." value={msgInput} onChange={e=>setMsgInput(e.target.value)} onKeyDown={e=>{if(e.key==="Enter")sendMessage();}}/>
            <button onClick={sendMessage} disabled={sending} style={{...s.btnS(true),padding:"12px 20px",flexShrink:0,opacity:sending?0.6:1}}>{sending?"Sending...":"Send"}</button>
          </div>}
        </div>
      </>;
    }

    // ─── Settings Page View ─────────────────────────────────────────────
    // Edit Profile opens over Settings too; Back and Save return to it.
    if(acctTab==="settings"&&!editingProfile){
      return<>{mobileHeader}<div style={s.hdr}><button aria-label="Back" style={s.bck} onClick={()=>setAcctTab("menu")}><I d={ic.back}/></button><span style={s.hdrT}>Settings</span></div>
        <div style={{...s.sec,maxWidth:500,margin:"0 auto"}}>
          <div style={s.panel}>
            <h2 style={{...s.title,marginBottom:4}}>Email Notifications</h2>
            <div style={{...s.help,marginBottom:16}}>Choose which emails you'd like to receive. {notifSaving&&<span style={{color:t.acc}}>Saving...</span>}</div>
            {notifPrefs&&<div style={{display:"flex",flexDirection:"column",gap:4}}>
              {[
                {key:"email_new_order",label:"New orders",desc:"Get notified when someone places an order from your kitchen",icon:"cart"},
                {key:"email_order_update",label:"Order updates",desc:"Status changes on your purchases (confirmed, ready, etc)",icon:"bag"},
                {key:"email_new_message",label:"New messages",desc:"When a buyer or seller sends you a message",icon:"msg"},
                {key:"email_dispute",label:"Disputes & issues",desc:"When a buyer reports an issue with your order",icon:"alert"},
                {key:"email_marketing",label:"Tips & updates",desc:"Baking tips, new features, and HomeBaked news",icon:"news"},
              ].map(pref=><label key={pref.key} style={{display:"flex",alignItems:"center",gap:12,padding:"14px 0",minHeight:44,borderBottom:`1px solid ${t.bdr}`,cursor:"pointer"}}>
                <div style={{position:"relative",width:44,height:24,borderRadius:12,background:notifPrefs[pref.key]?t.ok:t.bdr,transition:"background 0.2s",flexShrink:0}}>
                  <div style={{position:"absolute",top:2,left:notifPrefs[pref.key]?22:2,width:20,height:20,borderRadius:10,background:"#fff",boxShadow:"0 1px 3px rgba(0,0,0,0.2)",transition:"left 0.2s"}}/>
                  <input type="checkbox" role="switch" checked={!!notifPrefs[pref.key]} onChange={e=>updateNotifPref(pref.key,e.target.checked)} style={{position:"absolute",inset:0,width:"100%",height:"100%",margin:0,opacity:0,cursor:"pointer"}}/>
                </div>
                <div style={{flex:1}}>
                  <div style={{display:"flex",alignItems:"center",gap:6}}><span aria-hidden="true" style={{display:"flex",color:"#44403c"}}><I d={ic[pref.icon]} s={16}/></span><span style={{fontWeight:600,fontSize:14}}>{pref.label}</span></div>
                  <div style={{fontSize:12,color:t.mut,marginTop:2}}>{pref.desc}</div>
                </div>
              </label>)}
            </div>}
          </div>
          <div style={{...s.tip,background:"#eff6ff",color:"#1e40af",marginBottom:16}}>
            Email notifications will be sent to <strong>{session.user.email}</strong>. Push notifications are coming soon!
          </div>
          <div style={s.panel}>
            <h2 style={{...s.title,marginBottom:12}}>Account</h2>
            <button onClick={()=>{setEpFirst(profile?.first_name||"");setEpLast(profile?.last_name||"");setEpPhone(profile?.phone||"");setEpAddress(profile?.address||"");setEpSuburb(profile?.suburb||"");setEpState(profile?.state||"WA");setEpPostcode(profile?.postcode||"");setEditingProfile(true);}} style={{...s.btnOutline,width:"100%",marginBottom:8}}><I d={ic.edit} s={16}/> Edit Profile</button>
            {bp.mobile&&<button style={{...s.btnDanger,width:"100%"}} onClick={handleLogout}><I d={ic.logout} s={16}/> Sign Out</button>}
          </div>
          <div style={s.panel}>
            <h2 style={{...s.title,marginBottom:4}}>Danger zone</h2>
            {delReq?<div role="status" style={{fontSize:13,lineHeight:1.6,marginBottom:12,padding:12,borderRadius:t.rs,background:"#fef2f2",color:"#7f1d1d"}}>Deletion requested on {fmtDay(delReq)}. We'll delete your account by {fmtDay(deleteBy(delReq))}.</div>:<div style={{...s.help,marginBottom:12}}>Ask us to delete your account and all associated data. We'll do it within 30 days.</div>}
            {delReq===undefined?null:delReq?<button disabled={delBusy} onClick={cancelDeletion} style={{...s.btnOutline,opacity:delBusy?0.5:1}}>{delBusy?"Cancelling...":"Cancel request"}</button>:<button disabled={delBusy} onClick={requestDeletion} style={{...s.btnDanger,opacity:delBusy?0.5:1}}>{delBusy?"Sending...":"Request account deletion"}</button>}
          </div>
        </div>
      </>;
    }

    // ─── Edit Profile View ──────────────────────────────────────────────
    if(editingProfile){
      return<>{mobileHeader}<div style={s.hdr}><button aria-label="Back" style={s.bck} onClick={()=>setEditingProfile(false)}><I d={ic.back}/></button><span style={s.hdrT}>Edit Profile</span></div>
        <div style={{...s.sec,maxWidth:500,margin:"0 auto"}}>
          <div style={{display:"flex",gap:8,marginBottom:12}}><div style={{flex:1}}><label htmlFor="ep-first" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>First name *</label><input id="ep-first" autoComplete="given-name" style={s.inp} value={epFirst} onChange={e=>setEpFirst(e.target.value)}/></div><div style={{flex:1}}><label htmlFor="ep-last" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Last name *</label><input id="ep-last" autoComplete="family-name" style={s.inp} value={epLast} onChange={e=>setEpLast(e.target.value)}/></div></div>
          <div style={{marginBottom:12}}><label htmlFor="ep-email" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Email</label><input id="ep-email" style={{...s.inp,background:t.bg,color:t.mut}} value={session.user.email} disabled/></div>
          <div style={{marginBottom:12}}><label htmlFor="ep-phone" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Phone *</label><input id="ep-phone" autoComplete="tel" style={s.inp} type="tel" value={epPhone} onChange={e=>setEpPhone(e.target.value)}/></div>
          <div style={{marginBottom:12}}><label htmlFor="ep-addr" style={{fontSize:12,fontWeight:600,display:"block",marginBottom:4}}>Street address (optional)</label><input id="ep-addr" style={s.inp} value={epAddress} onChange={e=>setEpAddress(e.target.value)}/></div>
          <div style={{display:"flex",gap:8,marginBottom:16}}>
            {/* The suburb is picked from the list, like sign-up: it sets the map location used for distances and delivery prices. */}
            <div style={{flex:2}}><SuburbPicker label="Suburb *" placeholder="Start typing, e.g. Subiaco" initial={profile?.suburb?`${profile.suburb}, ${profile.state||"WA"}`:""} onPick={x=>{setEpSuburb(x.name);setEpState(x.state);}} onEdit={()=>setEpSuburb("")} inputStyle={{...s.inp,minHeight:44}}/></div>
            <div style={{flex:1}}><label htmlFor="ep-pc" style={{fontSize:13,fontWeight:600,display:"block",marginBottom:4}}>Postcode</label><input id="ep-pc" style={{...s.inp,minHeight:44}} inputMode="numeric" maxLength={4} value={epPostcode} onChange={e=>setEpPostcode(e.target.value.replace(/\D/g,"").slice(0,4))}/></div>
          </div>
          <button style={{...s.btn(true),opacity:epSaving?0.5:1}} disabled={epSaving} onClick={async()=>{
            if(!epFirst||!epLast||!epPhone){showError("Please fill in all fields");return;}
            if(!epSuburb){showError("Pick your suburb from the list");return;}
            if(epPostcode&&!/^\d{4}$/.test(epPostcode)){showError("Postcode must be 4 digits");return;}
            setEpSaving(true);
            // A new suburb moves the kitchen's map location with it.
            const moved=epSuburb!==profile?.suburb||epState!==profile?.state||profile?.lat==null;const coords=moved?await suburbCoords(epSuburb,epState):null;
            if(!coords&&(epSuburb!==profile?.suburb||epState!==profile?.state)){setEpSaving(false);showError("Couldn't look up that suburb — please try again");return;}
            const{error}=await supabase.from("profiles").update({first_name:epFirst,last_name:epLast,phone:epPhone,address:epAddress,suburb:epSuburb,state:epState,postcode:epPostcode,...(coords||{})}).eq("id",session.user.id);
            if(error){setEpSaving(false);showError("Couldn't save — please try again");return;}
            await loadProfile(session.user.id);if(coords)await loadSellers();
            setEpSaving(false);setEditingProfile(false);showToast("Profile updated!");
          }}>{epSaving?"Saving...":"Save Changes"}</button>
        </div>
      </>;
    }

    // ─── Main Account Page ──────────────────────────────────────────────
    const myPurchases=orders.filter(o=>o.buyer_id===session.user.id);
    const mySales=orders.filter(o=>o.seller_id===session.user.id);
    // Completed orders live on Overview (collapsed, 10 per page); Buying and Selling
    // show only orders that are still open, cancelled or disputed.
    const openPurchases=myPurchases.filter(o=>o.status!=="completed");
    const openSales=sortSellerOrders(mySales.filter(o=>o.status!=="completed"||openIssues[o.id]));
    const completed=orders.filter(o=>o.status==="completed").sort((a,b)=>new Date(b.created_at)-new Date(a.created_at));
    const pageCount=Math.max(1,Math.ceil(completed.length/COMPLETED_PAGE_SIZE));
    const page=Math.min(completedPage,pageCount-1);
    const completedShown=completed.slice(page*COMPLETED_PAGE_SIZE,(page+1)*COMPLETED_PAGE_SIZE);

    const acctTabs=[
      {id:"menu",label:"Overview"},
      {id:"purchases",label:`Buying${openPurchases.length?` (${openPurchases.length})`:""}`},
      {id:"sales",label:`Selling${openSales.length?` (${openSales.length})`:""}`},
      {id:"messages",label:`Messages${unreadCount?` (${unreadCount})`:""}`},
    ];

    return<>{tipOrder&&<TipSheet order={tipOrder} onClose={()=>setTipOrder(null)}/>}{mobileHeader}<div style={s.hdr}><span style={s.hdrT}>Account</span></div>
      <div style={{...s.sec,maxWidth:600,margin:"0 auto"}}>
        {/* Profile card */}
        <div style={s.panel}>
          <div style={{display:"flex",gap:14,alignItems:"center",marginBottom:12}}>
            <div style={{width:56,height:56,borderRadius:16,background:t.priL,display:"flex",alignItems:"center",justifyContent:"center",overflow:"hidden"}}>
              {profile?.shop_image_url?<img src={profile.shop_image_url} alt="" style={{width:"100%",height:"100%",objectFit:"cover"}}/>:<I d={ic.user} s={24} c={t.pri}/>}
            </div>
            <div style={{flex:1}}>
              <div style={{fontWeight:700,fontSize:17}}>{profile?.first_name} {profile?.last_name}</div>
              <div style={{fontSize:13,color:t.mut}}>{session.user.email}</div>
              {profile?.suburb&&<div style={{fontSize:12,color:t.mut}}>{profile.suburb}, {profile.state}</div>}
            </div>
          </div>
          <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
            <button onClick={()=>setAcctTab("settings")} style={{...s.btnS(false),display:"flex",alignItems:"center",gap:5,flex:1,justifyContent:"center",whiteSpace:"nowrap"}}><I d={ic.cog} s={14}/> Settings</button>
            <button onClick={()=>{setTab("sell");setView(null);}} style={{...s.btnS(false),display:"flex",alignItems:"center",gap:5,flex:1,justifyContent:"center",whiteSpace:"nowrap"}}><I d={ic.store} s={14}/> Kitchen</button>
            <button onClick={()=>{setEpFirst(profile?.first_name||"");setEpLast(profile?.last_name||"");setEpPhone(profile?.phone||"");setEpAddress(profile?.address||"");setEpSuburb(profile?.suburb||"");setEpState(profile?.state||"WA");setEpPostcode(profile?.postcode||"");setEditingProfile(true);}} style={{...s.btnS(false),display:"flex",alignItems:"center",gap:5,flex:1,justifyContent:"center",whiteSpace:"nowrap"}}><I d={ic.edit} s={14}/> Profile</button>
          </div>
        </div>

        {teamMsgs.length>0&&(()=>{const unread=teamMsgs.filter(m=>!m.read).length;return<button onClick={openTeam} style={{...s.card,width:"100%",padding:"12px 16px",marginBottom:16,minHeight:44,display:"flex",alignItems:"center",gap:10,border:"1px solid #f59e0b",background:"#fffbeb",cursor:"pointer",font:"inherit",textAlign:"left",color:t.txt}}>
          <I d={ic.msg} s={20} c={t.pri}/><span style={{flex:1,fontWeight:600,fontSize:14}}>Messages from HomeBaked</span>
          {unread>0&&<span style={s.badge("#b91c1c","#fff")}>{unread} new</span>}
        </button>;})()}

        {/* Admin entry (PM: its own row near the top, only for listed admins) */}
        {amAdmin&&<button type="button" onClick={()=>setView({type:"admin"})} style={{...s.card,width:"100%",minHeight:52,padding:"12px 16px",marginBottom:16,display:"flex",alignItems:"center",gap:10,cursor:"pointer",border:"none",textAlign:"left",font:"inherit",color:t.txt}}>
          <I d={ic.shield} s={18}/><span style={{flex:1}}><span style={{display:"block",fontWeight:700,fontSize:14}}>Admin</span><span style={{display:"block",fontSize:12,color:"#57534e"}}>Accounts, orders, moderation and deletions</span></span><span aria-hidden="true" style={{fontSize:18,color:"#57534e"}}>›</span>
        </button>}

        {/* Tabs */}
        <div style={{display:"flex",gap:4,marginBottom:16}}>
          {acctTabs.map(at=><button key={at.id} onClick={()=>setAcctTab(at.id)} aria-pressed={acctTab===at.id} style={{...s.chip(acctTab===at.id),flex:1,flexShrink:1,minWidth:0,textAlign:"center",padding:"8px 4px",fontSize:bp.mobile?11:12,overflow:"hidden",textOverflow:"ellipsis"}}>{at.label}</button>)}
        </div>

        {/* Overview tab */}
        {acctTab==="menu"&&<>
          <div style={s.panel}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}><h2 style={s.title}>Your Stats</h2></div>
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:12}}>
              <div style={{textAlign:"center"}}><div style={s.stat}>{myPurchases.length}</div><div style={{fontSize:12,color:"#57534e"}}>Purchases</div></div>
              <div style={{textAlign:"center"}}><div style={s.stat}>{mySales.length}</div><div style={{fontSize:12,color:"#57534e"}}>Sales</div></div>
              <div style={{textAlign:"center"}}><div style={s.stat}>{unreadCount}</div><div style={{fontSize:12,color:"#57534e"}}>Unread</div></div>
            </div>
          </div>
          <div style={s.panel}>
            <button onClick={()=>setCompletedOpen(v=>!v)} aria-expanded={completedOpen} style={{display:"flex",justifyContent:"space-between",alignItems:"center",width:"100%",minHeight:44,background:"none",border:"none",padding:0,cursor:"pointer",font:"inherit",color:t.txt}}>
              <h2 style={s.title}>Completed orders ({completed.length})</h2>
              <span aria-hidden="true" style={{display:"inline-flex",alignItems:"center",gap:4,fontSize:13,fontWeight:600,color:"#57534e"}}>{completedOpen?"Hide":"Show"}<span style={{display:"inline-flex",transform:completedOpen?"rotate(180deg)":"none"}}><I d={ic.chev} s={16}/></span></span>
            </button>
            {completedOpen&&<div style={{marginTop:12}}>
              {ordersLoading?<OrderCardSkeleton/>:ordersError?retryOrders:completed.length===0?<div style={{fontSize:13,color:t.mut,textAlign:"center",padding:12}}>No completed orders yet.</div>:<>
              {completedShown.map(o=>{const bought=o.buyer_id===session.user.id;return<div key={o.id} style={{borderTop:`1px solid ${t.bdr}`,padding:"10px 0"}}>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",gap:8}}>
                  <div style={{fontWeight:600,fontSize:13}}>{bought?`Bought from ${partyName(o,"seller")}`:`Sold to ${partyName(o,"buyer")}`}</div>
                  <div style={s.price}>{money(o.total)}</div>
                </div>
                <div style={{fontSize:12,color:t.mut,margin:"2px 0 6px"}}>{o.order_items?.map(oi=>`${oi.quantity}x ${oi.item_name}`).join(", ")} · <span style={{display:"inline-flex",alignItems:"center",gap:4,verticalAlign:"middle"}}><I d={o.method==="pickup"?ic.bag:ic.truck} s={13}/>{o.method}</span></div>
                {tipFor(o)&&<div style={{fontSize:12,fontWeight:600,color:"#166534",margin:"0 0 6px"}}>{tipFor(o).status==="refunded"?`Tip of ${money(tipFor(o).amount_cents/100)} refunded`:bought?`You tipped ${money(tipFor(o).amount_cents/100)}`:`Tip ${money(tipFor(o).amount_cents/100)}${tipFor(o).net_cents!=null?` (${money(tipFor(o).net_cents/100)} after Stripe's fee)`:""}`}</div>}
                {openIssues[o.id]?<div style={{fontSize:13,margin:"0 0 6px"}}><b style={{color:"#b91c1c"}}>{bought?"You reported a problem.":"The buyer reported a problem."}</b> {bought?"The baker has 24 hours to reply.":"See Selling to answer it."}{bought&&<IssuePhotos paths={openIssues[o.id].photos}/>}</div>
                  :bought&&o.seller_id&&reportWindow(o)&&<div style={{fontSize:12,color:"#57534e",margin:"0 0 6px"}}>{reportWindow(o)==="open"?<><button onClick={()=>{setReportingOrder(o);setDisputeReason("");setDisputeDesc("");}} style={{background:"none",border:"none",padding:0,minHeight:44,font:"inherit",fontWeight:600,color:"#b91c1c",textDecoration:"underline",cursor:"pointer"}}>Report a problem</button> by {fmtDeadline(o.report_deadline)}</>:"The time to report a problem has ended. Message the baker."}</div>}
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:6,flexWrap:"wrap"}}>
                  <span style={{fontSize:11,color:t.mut}}>{new Date(o.created_at).toLocaleDateString("en-AU",{day:"numeric",month:"short",year:"numeric"})}</span>
                  <div style={{display:"flex",gap:6}}>
                    {canTip(o)&&<button onClick={()=>setTipOrder(o)} aria-label={`Tip ${partyName(o,"seller")}`} style={s.btnOutline}>Tip</button>}
                    {bought&&!reviewedOrderIds.includes(o.id)&&<button onClick={()=>{setReviewingOrder(o);setReviewRating(0);setReviewComment("");}} style={s.btnPrimary}>Review</button>}
                    {bought&&reviewedOrderIds.includes(o.id)&&<span style={s.status("completed")}><I d={ic.check} s={13}/>Reviewed</span>}
                    <button onClick={()=>openChat(o)} style={s.btnOutline}><I d={ic.msg} s={14}/>Message</button>
                  </div>
                </div>
              </div>;})}
              {pageCount>1&&<div style={{display:"flex",justifyContent:"space-between",alignItems:"center",borderTop:`1px solid ${t.bdr}`,paddingTop:10}}>
                <button disabled={page===0} onClick={()=>setCompletedPage(page-1)} style={{...s.btnS(false),fontSize:12,opacity:page===0?0.4:1}}>← Newer</button>
                <span style={{fontSize:12,color:t.mut}}>Page {page+1} of {pageCount}</span>
                <button disabled={page>=pageCount-1} onClick={()=>setCompletedPage(page+1)} style={{...s.btnS(false),fontSize:12,opacity:page>=pageCount-1?0.4:1}}>Older →</button>
              </div>}
              </>}
            </div>}
          </div>
          <div style={s.panel}>
            <div style={{fontSize:12,color:t.mut,marginBottom:4}}>App version</div>
            <div style={{fontWeight:600,fontSize:14}}>HomeBaked v0.3.0</div>
            <div style={{fontSize:12,color:t.mut,marginTop:8}}>{ATTRIBUTION}.</div>
          </div>
        </>}

        {/* Purchases (Buying) tab */}
        {acctTab==="purchases"&&<>
          <h2 style={{...s.title,marginBottom:12}}>My Purchases</h2>
          {ordersLoading?<div style={{display:"flex",flexDirection:"column",gap:10}}>{[0,1].map(i=><OrderCardSkeleton key={i}/>)}</div>:ordersError?retryOrders:<>
          {openPurchases.length===0&&(myPurchases.length?<div style={{textAlign:"center",padding:40,color:t.mut}}><EmptyIcon d={ic.check}/><div style={{fontWeight:600}}>No open orders</div><div style={{fontSize:13,marginTop:4}}>Your completed orders are on the Overview tab.</div></div>:<div style={{textAlign:"center",padding:40,color:t.mut}}><EmptyIcon d={ic.cart}/><div style={{fontWeight:600}}>No purchases yet</div><div style={{fontSize:13,marginTop:4}}>Browse local bakers and place your first order!</div></div>)}
          {openPurchases.map(o=><div key={o.id} style={s.panel}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
              <div style={{display:"flex",gap:10,alignItems:"center"}}>
                <div style={{width:40,height:40,borderRadius:10,background:t.priL,display:"flex",alignItems:"center",justifyContent:"center",fontSize:20,overflow:"hidden"}}>{o.seller?.shop_image_url?<img src={o.seller.shop_image_url} alt="" style={{width:"100%",height:"100%",objectFit:"cover"}}/>:<Food e={o.seller?.avatar_emoji} lazy/>}</div>
                <div><div style={{fontWeight:600,fontSize:14}}>{partyName(o,"seller")}</div><div style={{fontSize:11,color:t.mut}}>{o.seller?.suburb}</div></div>
              </div>
              <div style={{textAlign:"right"}}><div style={s.price}>{money(o.total)}</div><div style={{fontSize:11,color:t.mut}}><span style={{display:"inline-flex",alignItems:"center",gap:4,verticalAlign:"middle"}}><I d={o.method==="pickup"?ic.bag:ic.truck} s={13}/>{o.method}</span></div></div>
            </div>
            {fulfilLine(o)&&<div style={{fontSize:13,fontWeight:600,marginBottom:4}}>{fulfilLine(o)}</div>}
            <div style={{fontSize:12,color:t.mut,marginBottom:8}}>{o.order_items?.map(oi=>`${oi.quantity}x ${oi.item_name}`).join(", ")}</div>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
              <StatusPill o={o} s={s}/>
              <div style={{display:"flex",gap:6}}>
                {o.status==="completed"&&!reviewedOrderIds.includes(o.id)&&<button onClick={()=>{setReviewingOrder(o);setReviewRating(0);setReviewComment("");}} style={s.btnPrimary}>Review</button>}
                {o.status==="completed"&&reviewedOrderIds.includes(o.id)&&<span style={s.status("completed")}><I d={ic.check} s={13}/>Reviewed</span>}
                <button onClick={()=>openChat(o)} style={s.btnOutline}><I d={ic.msg} s={14}/>Message</button>
                {o.status!=="cancelled"&&o.status!=="disputed"&&o.status!=="completed"&&<button onClick={()=>{setReportingOrder(o);setDisputeReason("");setDisputeDesc("");}} style={s.btnDanger}><I d={ic.alert} s={14}/>Report Issue</button>}
              </div>
            </div>
            <div style={{fontSize:10,color:t.mut,marginTop:6}}>{new Date(o.created_at).toLocaleString("en-AU",{day:"numeric",month:"short",year:"numeric",hour:"numeric",minute:"2-digit"})}</div>
          </div>)}
          </>}
        </>}

        {/* Sales (Selling) tab */}
        {acctTab==="sales"&&<>
          <h2 style={{...s.title,marginBottom:12}}>My Sales</h2>
          {ordersLoading?<div style={{display:"flex",flexDirection:"column",gap:10}}>{[0,1].map(i=><OrderCardSkeleton key={i}/>)}</div>:ordersError?retryOrders:<>
          {openSales.length===0&&(mySales.length?<div style={{textAlign:"center",padding:40,color:t.mut}}><EmptyIcon d={ic.check}/><div style={{fontWeight:600}}>No open orders</div><div style={{fontSize:13,marginTop:4}}>Your completed sales are on the Overview tab.</div></div>:<div style={{textAlign:"center",padding:40,color:t.mut}}><EmptyIcon d={ic.store}/><div style={{fontWeight:600}}>No sales yet</div><div style={{fontSize:13,marginTop:4}}>Once customers order from your kitchen, they'll appear here.</div></div>)}
          {openSales.map(o=><div key={o.id} style={s.panel}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
              <div><div style={{fontWeight:600,fontSize:14}}>Order from {partyName(o,"buyer")}</div><div style={{fontSize:11,color:t.mut}}>{o.method==="delivery"&&o.delivery_suburb?`${o.delivery_suburb}${o.delivery_km!=null?` · ${Number(o.delivery_km)} km`:""}`:o.buyer?.suburb}</div></div>
              <div style={{textAlign:"right"}}><div style={s.price}>{money(o.total)}</div><div style={{fontSize:11,color:t.mut}}><span style={{display:"inline-flex",alignItems:"center",gap:4,verticalAlign:"middle"}}><I d={o.method==="pickup"?ic.bag:ic.truck} s={13}/>{o.method}</span></div></div>
            </div>
            {fulfilLine(o)&&<div style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap",fontSize:13,fontWeight:600,marginBottom:4}}><span>{fulfilLine(o)}</span>{dueBadge(o,profile?.state)&&<span style={s.status("due")}>{dueBadge(o,profile?.state)}</span>}</div>}
            <div style={{fontSize:12,color:t.mut,marginBottom:8}}>{o.order_items?.map(oi=>`${oi.quantity}x ${oi.item_name}`).join(", ")}</div>
            {o.notes&&<div style={{fontSize:13,marginBottom:8,padding:"8px 10px",background:"#f5f5f4",borderRadius:t.rs,whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}><b>Notes:</b> {o.notes}</div>}
            {/* Delivery address (16 Dec): the database shows the contact only while the order is open. */}
            {o.contact&&["pending","confirmed","ready"].includes(o.status)&&<div style={{fontSize:13,marginBottom:8,padding:"8px 10px",border:`1px solid ${t.bdr}`,borderRadius:t.rs}}>
              {o.method==="delivery"&&o.contact.address_line&&<><div style={{fontWeight:600,overflowWrap:"anywhere"}}>{o.contact.address_line}</div>
                {o.contact.instructions&&<div style={{color:t.mut,marginTop:4,whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}><b>Instructions:</b> {o.contact.instructions}</div>}</>}
              <div style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:o.method==="delivery"&&o.contact.address_line?8:0}}>
                {o.method==="delivery"&&o.contact.address_line&&<a href={mapsUrl(o.contact.address_line)} target="_blank" rel="noopener noreferrer" style={s.btnOutline}>Open in Maps</a>}
                {o.contact.buyer_phone&&<a href={telUrl(o.contact.buyer_phone)} style={s.btnOutline}>Call {partyName(o,"buyer")}</a>}
              </div>
            </div>}
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
              <StatusPill o={o} s={s}/>
              <button onClick={()=>openChat(o)} style={s.btnOutline}><I d={ic.msg} s={14}/>Message</button>
            </div>
            {o.status!=="completed"&&o.status!=="cancelled"&&o.status!=="disputed"&&<div>
              <div style={{...s.help,fontWeight:600,marginBottom:6}}>Update status</div>
              <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
                {[{status:"confirmed",label:"Confirm",icon:"check"},{status:"ready",label:o.method==="pickup"?"Ready for Pickup":"Out for Delivery",icon:o.method==="pickup"?"bag":"truck"},{status:"completed",label:"Complete",icon:"check"},{status:"cancelled",label:"Cancel",icon:"x",danger:true}]
                // T-1: an order can't be marked completed before the day it's due (the server refuses too).
                .filter(st=>nextStatuses(o.status).includes(st.status)&&!(st.status==="completed"&&o.fulfil_date&&o.fulfil_date>todayIn(stateTimezone(profile?.state))))
                .map((st,i)=><button key={st.status} disabled={statusBusy===o.id} onClick={async()=>{
                  if(st.status==="cancelled"&&!window.confirm(`Cancel this order from ${partyName(o,"buyer")}? We'll tell them it's cancelled. You can't undo this.`))return;
                  setStatusBusy(o.id);
                  const{ok,error}=await updateOrderStatus(supabase,{order:o,status:st.status,sellerId:session.user.id});setStatusBusy(null);
                  if(!ok){showError(error?.code==="22023"&&/^This order is due/.test(error.message||"")?error.message:"Couldn't update the order — please try again");loadOrders();return;}
                  loadOrders();showToast(`Order ${st.status}`);
                }} style={{...(st.danger?s.btnDanger:i===0?s.btnPrimary:s.btnOutline),opacity:statusBusy===o.id?0.6:1}}>{st.icon&&<span aria-hidden="true" style={{display:"inline-flex"}}><I d={ic[st.icon]} s={14}/></span>}{st.label}</button>)}
              </div>
              {o.fulfil_date&&o.fulfil_date>todayIn(stateTimezone(profile?.state))&&<div style={{fontSize:12,color:t.mut,marginTop:6}}>You can mark it completed from {fmtDate(o.fulfil_date)}.</div>}
            </div>}
            {(o.status==="disputed"||openIssues[o.id])&&<div style={{marginTop:8,padding:12,border:"1px solid #fecaca",borderRadius:t.rs}}>
              <div style={{fontSize:13,fontWeight:600,color:"#b91c1c",marginBottom:8,display:"flex",alignItems:"center",gap:6}}><I d={ic.alert} s={16}/>Buyer reported an issue</div>
              {openIssues[o.id]&&<div style={{fontSize:13,marginBottom:8,overflowWrap:"anywhere",whiteSpace:"pre-wrap"}}>{openIssues[o.id].description}<IssuePhotos paths={openIssues[o.id].photos}/></div>}
              <div style={{fontSize:12,color:t.mut,marginBottom:10}}>Please message the buyer to resolve. Once agreed, choose an action:</div>
              <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
                <button onClick={async()=>{
                  const{ok}=await resolveDispute(supabase,{order:o,sellerId:session.user.id,outcome:"resolved"});
                  if(!ok){showError("Couldn't update the order — please try again");loadOrders();return;}
                  loadOrders();showToast("Dispute resolved");
                }} style={s.btnPrimary}><I d={ic.check} s={14}/>Mark Resolved</button>
                <button onClick={async()=>{
                  const{ok}=await resolveDispute(supabase,{order:o,sellerId:session.user.id,outcome:"refund"});
                  if(!ok){showError("Couldn't update the order — please try again");loadOrders();return;}
                  loadOrders();showToast("Refund offered");
                }} style={s.btnOutline}>Offer Refund</button>
                <button onClick={()=>openChat(o)} style={s.btnOutline}><I d={ic.msg} s={14}/>Message Buyer</button>
              </div>
            </div>}
            <div style={{fontSize:10,color:t.mut,marginTop:6}}>{new Date(o.created_at).toLocaleString("en-AU",{day:"numeric",month:"short",year:"numeric",hour:"numeric",minute:"2-digit"})}</div>
          </div>)}
          </>}
        </>}

        {/* Messages tab */}
        {acctTab==="messages"&&<>
          {ordersError&&retryOrders}{!ordersError&&orders.length===0&&<div style={{textAlign:"center",padding:40,color:t.mut}}><EmptyIcon d={ic.msg}/><div style={{fontWeight:600}}>No conversations yet</div><div style={{fontSize:13,marginTop:4}}>Messages will appear here after you place or receive an order.</div></div>}
          {orders.map(o=>{
            const isBuyer=o.buyer_id===session.user.id;
            const other=isBuyer?o.seller:o.buyer;
            return<div key={o.id} style={{...s.card,padding:14,marginBottom:8,cursor:"pointer"}} onClick={()=>openChat(o)}>
              <div style={{display:"flex",gap:10,alignItems:"center"}}>
                <div style={{width:44,height:44,borderRadius:12,background:t.priL,display:"flex",alignItems:"center",justifyContent:"center",fontSize:20,overflow:"hidden",flexShrink:0}}>{other?.shop_image_url?<img src={other.shop_image_url} alt="" style={{width:"100%",height:"100%",objectFit:"cover"}}/>:<Food e={other?.avatar_emoji} lazy/>}</div>
                <div style={{flex:1,minWidth:0}}>
                  <div style={{fontWeight:600,fontSize:14}}>{partyName(o,isBuyer?"seller":"buyer")}</div>
                  <div style={{fontSize:12,color:t.mut,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>Order #{o.id.slice(0,8)} · {money(o.total)} · {o.order_items?.map(oi=>oi.item_name).join(", ")}</div>
                </div>
                <div style={{textAlign:"right",flexShrink:0}}>
                  <div style={{fontSize:11,color:t.mut}}>{new Date(o.created_at).toLocaleDateString("en-AU",{day:"numeric",month:"short"})}</div>
                  <span style={{...s.status("neutral"),marginTop:4}}>{isBuyer?"Purchased":"Sold"}</span>
                </div>
              </div>
            </div>;
          })}
        </>}

      </div>
    </>;
  };
