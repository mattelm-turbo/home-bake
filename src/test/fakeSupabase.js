// In-memory stand-in for the Supabase client, so App.jsx can be rendered in tests
// without a network. Every query is recorded in `calls` so tests can assert on what
// the app tried to write.
import { vi } from "vitest";
import { fmtDate, stateTimezone, todayIn } from "../lib/timing.js";
import { decodeSuburbs } from "../lib/suburbs.js";
import { SUBURBS_FIXTURE } from "./suburbsFixture.js";
import { addressLine, addressPayload, addressProblem } from "../lib/address.js";
const FAKE_SUBURBS = decodeSuburbs(SUBURBS_FIXTURE);

// Mirrors the column grants on dev/live: the browser may read only these profiles columns.
// Selecting "*" or a private column (email, phone, address...) is a permission error.
export const PUBLIC_PROFILE_COLUMNS = ["id", "name", "handle", "suburb", "state", "bio", "avatar_emoji", "avatar_url",
  "delivery", "pickup", "verified", "created_at", "shop_image_url", "lat", "lng", "cuisine", "shop_hidden", "orders_paused", "tips_enabled",
  "notice_days", "bake_days", "completed_orders", "delivery_fee", "delivery_radius_km", "delivery_fees", "daily_limit"];
// Top-level columns of a select string, ignoring embedded relations like menu_items(*).
const topLevelColumns = sel => (sel || "*").replace(/[\w!]+\([^)]*\)/g, "").split(",").map(c => c.trim()).filter(Boolean);

export function createFakeSupabase(initial = {}) {
  const db = structuredClone({ profiles: [], menu_items: [], gallery_images: [], reviews: [], orders: [],
    order_items: [], order_contacts: [], messages: [], notification_prefs: [], disputes: [], tips: [], ...initial });
  const calls = [];
  const failing = new Set();
  let session = null;
  // MFA and admin state for the Admin Dashboard tests.
  const mfa = { aal: "aal1", factors: [], code: "123456", ipMismatch: 0 };
  const adminIds = new Set();
  const adminRpc = {};
  const authListeners = new Set();
  let nextId = 1;

  function query(table) {
    const st = { table, op: "select", filters: [], payload: null, single: false, maybe: false, head: false, columns: null };
    const run = () => {
      calls.push({ table: st.table, op: st.op, payload: st.payload, filters: st.filters });
      if (failing.has(`${st.table}.${st.op}`)) return { data: null, error: { message: "network error" } };
      const rows = db[st.table] || (db[st.table] = []);
      // Like dev after item 4: no direct writes to orders, order_items or disputes.
      if ((st.table === "orders" && ["insert", "update", "upsert", "delete"].includes(st.op)) ||
          (["order_items", "disputes"].includes(st.table) && st.op !== "select")) {
        return { data: null, error: { code: "42501", message: `permission denied for table ${st.table}` } };
      }
      // "menu_items.active" with menu_items!inner: only profiles that have such an item.
      const match = r => st.filters.every(([k, v, kind]) => k.startsWith("menu_items.") ? db.menu_items.some(m => m.seller_id === r.id && m[k.slice(11)] === v) : kind === "in" ? v.includes(r[k]) : kind === "is" ? (v === null ? r[k] == null : r[k] === v) : r[k] === v);
      if (st.op === "insert") {
        const items = (Array.isArray(st.payload) ? st.payload : [st.payload]).map(p => ({ id: `id-${nextId++}`, created_at: new Date().toISOString(), active: true, ...p }));
        rows.push(...items);
        return { data: st.single ? items[0] : items, error: null };
      }
      if (st.op === "upsert") {
        const p = st.payload; const i = rows.findIndex(r => r.id === p.id);
        // Like dev: an upsert onto an existing profile also updates id, which the column
        // grants don't allow, so PostgREST refuses it (item 23).
        if (st.table === "profiles" && i > -1) return { data: null, error: { code: "42501", message: "permission denied for table profiles" } };
        if (i > -1) rows[i] = { ...rows[i], ...p }; else rows.push({ created_at: new Date().toISOString(), ...p });
        return { data: p, error: null };
      }
      // Like dev after 20261205000100: clients can't write council_declared_at; it is set
      // only by declare_council().
      if (st.table === "profiles" && ["insert", "update", "upsert"].includes(st.op) &&
          [].concat(st.payload).some(p => p && "council_declared_at" in p)) {
        return { data: null, error: { code: "42501", message: "permission denied for table profiles (council_declared_at)" } };
      }
      if (st.op === "update") { const hit = rows.filter(match); hit.forEach(r => Object.assign(r, st.payload)); return { data: hit.map(r => ({ ...r })), error: null }; }
      if (st.op === "delete") { db[st.table] = rows.filter(r => !match(r)); return { data: null, error: null }; }
      let cols = null;
      if (st.table === "profiles") {
        cols = topLevelColumns(st.columns);
        const denied = cols.filter(c => !PUBLIC_PROFILE_COLUMNS.includes(c));
        if (denied.length) return { data: null, error: { code: "42501", message: `permission denied for table profiles (${denied.join(", ")})` } };
      }
      // 20261216000300: contact:order_contacts(*) is the buyer's always, the seller's only while open.
      const contactFor = o => {
        const c = db.order_contacts.find(x => x.order_id === o.id); const me = session?.user?.id;
        return c && (o.buyer_id === me || (o.seller_id === me && ["pending", "confirmed", "ready"].includes(o.status))) ? { ...c } : null;
      };
      let out = rows.filter(match).map(r => {
        if (st.table === "orders" && /order_contacts/.test(st.columns || "")) return { ...r, contact: contactFor(r) };
        if (st.table !== "profiles") return { ...r };
        const pub = Object.fromEntries(cols.map(c => [c, r[c]]));
        return { ...pub, menu_items: db.menu_items.filter(m => m.seller_id === r.id), gallery_images: db.gallery_images.filter(g => g.seller_id === r.id) };
      });
      if (st.head) return { count: out.length, data: null, error: null };
      if (st.maybe) return { data: out[0] ?? null, error: null };
      if (st.single) return out[0] ? { data: out[0], error: null } : { data: null, error: { message: "no rows" } };
      return { data: out, error: null };
    };
    const b = {
      select(c, opts) { if (st.op === "select") { st.columns = c; if (opts?.head) st.head = true; } return b; },
      insert(p) { st.op = "insert"; st.payload = p; return b; },
      upsert(p) { st.op = "upsert"; st.payload = p; return b; },
      update(p) { st.op = "update"; st.payload = p; return b; },
      delete() { st.op = "delete"; return b; },
      eq(k, v) { st.filters.push([k, v]); return b; },
      in(k, v) { st.filters.push([k, v, "in"]); return b; },
      is(k, v) { st.filters.push([k, v, "is"]); return b; },
      or() { return b; }, order() { return b; },
      single() { st.single = true; return b; },
      maybeSingle() { st.maybe = true; return b; },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); },
    };
    return b;
  }

  // Mirrors public.place_order (supabase/migrations/20261203000400_place_order.sql): names,
  // prices and sellers come from menu_items, one order per baker, each kitchen's own delivery fee
  // (20261214000400: fee, radius and daily limit),
  // all or nothing, a repeated idempotency_key returns the orders already placed, no
  // ordering from your own shop, and at most 10 orders per buyer per hour (S-1, S-2).
  function placeOrder({ items, method, delivery_address, idempotency_key, fulfil = null, delivery = null }) {
    if (!session) return { data: null, error: { code: "28000", message: "sign in required" } };
    const fail = message => ({ data: null, error: { code: "22023", message } });
    const summary = o => ({ order_id: o.id, seller_id: o.seller_id, total: o.total });
    if (!["pickup", "delivery"].includes(method)) return fail("method must be pickup or delivery");
    let addr = method === "delivery" ? (delivery_address || "").trim() : ""; let addrOverride = null;
    if (method === "delivery" && !addr) return fail("a delivery address is required");
    // From 20261216000200 only {suburb_id} is accepted; the location comes from the suburb list.
    if (method === "delivery") {
      const sub = delivery && typeof delivery.suburb_id === "number" ? FAKE_SUBURBS.find(x => x.id === delivery.suburb_id) : null;
      if (!sub) return fail("Choose your suburb for delivery");
      const a = delivery.address;
      if (a) {
        const problem = addressProblem(a);
        if (problem) return fail(problem);
      }
      delivery = { suburb: sub.name, state: sub.state, lat: sub.lat, lng: sub.lng, address: a ? addressPayload(a) : null };
      if (a) addrOverride = addressLine(a, sub);
    }
    if (!Array.isArray(items) || !items.length) return fail("items must be a list of 1 to 100 lines");
    if (items.some(l => !Number.isInteger(l.qty) || l.qty < 1 || l.qty > 99)) return fail("each line needs a menu_item_id and a qty from 1 to 99");
    const menu = items.map(l => db.menu_items.find(m => m.id === l.menu_item_id));
    if (menu.some(m => !m || m.active === false)) return fail("an item in your cart is no longer available");
    // Order timing (20261212000100): sold out is always refused; with fulfil, every kitchen needs a date and window.
    const sold = menu.find(m => m.sold_out);
    if (sold) return fail(`${sold.name} is sold out`);
    if (idempotency_key) {
      const prior = db.orders.filter(o => o.buyer_id === session.user.id && o.idempotency_key === idempotency_key);
      if (prior.length) return { data: prior.map(summary), error: null };
    }
    const recent = db.orders.filter(o => o.buyer_id === session.user.id && Date.now() - new Date(o.created_at) < 3600e3);
    if (recent.length >= 10) return { data: null, error: { code: "54000", message: "You've placed a lot of orders in the last hour. Please try again later." } };
    if (menu.some(m => m.seller_id === session.user.id)) return fail("You can't order from your own shop.");
    const sellers = [...new Set(menu.map(m => m.seller_id))];
    // Mirrors the orders_refuse_paused_kitchen trigger (20261210000100).
    if (sellers.some(id => db.profiles.find(p => p.id === id)?.orders_paused)) return fail("this kitchen is not currently accepting orders");
    const nameOf = id => db.profiles.find(p => p.id === id)?.name || "this kitchen";
    if (fulfil) {
      for (const id of sellers) {
        const f = fulfil[id];
        if (!f || !/^\d{4}-\d{2}-\d{2}$/.test(f.date || "")) return fail(`Choose a date for ${nameOf(id)}`);
        if (!["morning", "afternoon", "evening"].includes(f.window)) return fail(`Choose a time for ${nameOf(id)}`);
        if ((f.notes || "").trim().length > 300) return fail(`Notes for ${nameOf(id)} can be up to 300 characters`);
        const k = db.profiles.find(p => p.id === id) || {};
        if (k.daily_limit != null && db.orders.filter(o => o.seller_id === id && o.fulfil_date === f.date && o.status !== "cancelled").length >= k.daily_limit)
          return fail(`${nameOf(id)} is fully booked on ${f.date}. Please choose another date.`);
      }
    }
    const kmOf = k => {
      if (k.lat == null || k.lng == null) return null;
      const r = x => x * Math.PI / 180, a = Math.sin(r(delivery.lat - k.lat) / 2) ** 2 + Math.cos(r(k.lat)) * Math.cos(r(delivery.lat)) * Math.sin(r(delivery.lng - k.lng) / 2) ** 2;
      return Math.round(6371 * 2 * Math.asin(Math.sqrt(a)) * 10) / 10;
    };
    const feeFor = {}, kmFor = {};
    if (method === "delivery") {
      for (const id of sellers) {
        const k = db.profiles.find(p => p.id === id) || {};
        if (!k.delivery) return fail(`${nameOf(id)} doesn't offer delivery. Choose Pickup or remove their items.`);
        kmFor[id] = kmOf(k);
        // Per-distance prices (20261215000100): the smallest priced distance covering the buyer.
        const bands = Object.entries(k.delivery_fees || { [k.delivery_radius_km ?? 15]: k.delivery_fee ?? 8.5 })
          .map(([km, fee]) => [Number(km), Number(fee)]).sort((a, b) => a[0] - b[0]);
        const far = bands[bands.length - 1];
        const band = kmFor[id] == null ? far : bands.find(([km]) => km >= kmFor[id]);
        if (!band) return fail(`${nameOf(id)} doesn't deliver to ${delivery.suburb.trim()} (delivers within ${far[0]} km). Choose Pickup or remove their items.`);
        feeFor[id] = band[1];
      }
    }
    if (addrOverride) addr = addrOverride;
    const placed = sellers.map(sellerId => {
      const order = { id: `id-${nextId++}`, created_at: new Date().toISOString(), buyer_id: session.user.id, seller_id: sellerId,
        method, delivery_address: method === "delivery" ? `${delivery.suburb} ${delivery.state}` : "", status: "pending", notes: (fulfil?.[sellerId]?.notes || "").trim(), idempotency_key: idempotency_key ?? null, total: 0,
        fulfil_date: fulfil?.[sellerId]?.date ?? null, fulfil_window: fulfil?.[sellerId]?.window ?? null,
        delivery_fee: feeFor[sellerId] ?? 0, delivery_suburb: method === "delivery" ? delivery.suburb.trim() : null, delivery_km: kmFor[sellerId] ?? null };
      const lines = {};
      items.forEach((l, i) => {
        const m = menu[i];
        if (m.seller_id !== sellerId) return;
        lines[m.id] ??= { id: `id-${nextId++}`, order_id: order.id, menu_item_id: m.id, item_name: m.name, quantity: 0, unit_price: m.price };
        lines[m.id].quantity += l.qty;
      });
      const rows = Object.values(lines);
      order.total = Math.round((rows.reduce((t, r) => t + r.quantity * r.unit_price, 0) + order.delivery_fee) * 100) / 100;
      db.orders.push(order);
      db.order_items.push(...rows);
      const a = method === "delivery" ? delivery.address : null;
      const me = db.profiles.find(p => p.id === session.user.id);
      // 20261216000400: orders keep "Suburb STATE"; the full address and an AU phone go here.
      const phone = (me?.phone || "").replace(/[\s()-]/g, "");
      db.order_contacts.push({ order_id: order.id, buyer_phone: /^(\+61|0)[23478]\d{8}$/.test(phone) ? phone : null,
        address_line: method === "delivery" ? addr : null, closed_at: null, unit: a?.unit || null,
        street_no: a?.number || null, street: a?.street || null, postcode: a?.postcode || null, instructions: a?.instructions || null });
      return order;
    });
    return { data: placed.map(summary), error: null };
  }

  // Mirror supabase/migrations/20261203000700_order_status_rpcs.sql: orders and disputes
  // change only through these, with the same who-may and which-move rules.
  const SELLER_MOVES = { pending: ["confirmed", "ready", "completed", "cancelled"], confirmed: ["ready", "completed", "cancelled"], ready: ["completed", "cancelled"] };
  const rpcErr = (code, message) => ({ data: null, error: { code, message } });
  function setOrderStatus({ order_id, status }) {
    const o = db.orders.find(r => r.id === order_id);
    if (!session) return rpcErr("28000", "sign in required");
    if (!o) return rpcErr("P0002", "order not found");
    if (o.seller_id !== session.user.id) return rpcErr("42501", "only the seller can change this order's status");
    if (!(SELLER_MOVES[o.status] || []).includes(status)) return rpcErr("22023", `status change ${o.status} -> ${status} not allowed`);
    // 20261214000500 (T-1): not completed before its due date, in the kitchen's timezone.
    if (status === "completed" && o.fulfil_date) {
      const k = db.profiles.find(p => p.id === o.seller_id);
      if (o.fulfil_date > todayIn(stateTimezone(k?.state))) return rpcErr("22023", `This order is due ${fmtDate(o.fulfil_date)}. You can mark it completed from that day.`);
    }
    o.status = status;
    return { data: { order_id, status }, error: null };
  }
  function reportIssue({ order_id, reason, description, photos = [] }) {
    const o = db.orders.find(r => r.id === order_id);
    if (!session) return rpcErr("28000", "sign in required");
    if (!o) return rpcErr("P0002", "order not found");
    if (o.buyer_id !== session.user.id) return rpcErr("42501", "only the buyer can report an issue with this order");
    const done = o.status === "completed";
    if (done && !(new Date(o.report_deadline || 0) > Date.now())) return rpcErr("22023", "The time to report a problem has ended. Message the baker.");
    if (!done && !["pending", "confirmed", "ready"].includes(o.status)) return rpcErr("22023", `an issue can't be reported on a ${o.status} order`);
    if (!(description || "").trim()) return rpcErr("22023", "please describe the issue (up to 2000 characters)");
    const d = { id: `id-${nextId++}`, order_id, buyer_id: o.buyer_id, seller_id: o.seller_id, reason, description: description.trim(), photos, status: "open", created_at: new Date().toISOString() };
    db.disputes.push(d);
    if (!done) o.status = "disputed";
    return { data: { order_id, dispute_id: d.id, status: "disputed" }, error: null };
  }
  function resolveDispute({ order_id, outcome }) {
    const o = db.orders.find(r => r.id === order_id);
    if (!session) return rpcErr("28000", "sign in required");
    if (!o) return rpcErr("P0002", "order not found");
    if (o.seller_id !== session.user.id) return rpcErr("42501", "only the seller can resolve this issue");
    // 20261223000400: a report on a completed order leaves it completed.
    const late = o.status === "completed" && db.disputes.some(d => d.order_id === order_id && d.status === "open");
    if (o.status !== "disputed" && !late) return rpcErr("22023", "this order has no open issue");
    const how = { resolved: ["completed", "resolved_by_seller"], refund: [late ? "completed" : "cancelled", "refund_offered"] }[outcome];
    if (!how) return rpcErr("22023", "outcome must be resolved or refund");
    db.disputes.filter(d => d.order_id === order_id && d.status === "open").forEach(d => Object.assign(d, { status: "resolved", resolution: how[1], resolved_at: new Date().toISOString() }));
    o.status = how[0];
    return { data: { order_id, status: how[0], resolution: how[1] }, error: null };
  }

  const client = {
    from: query,
    // get_my_profile(): the signed-in user's full row, private columns included.
    rpc: vi.fn((name, args) => {
      let maybe = false;
      const run = () => {
        calls.push({ table: `rpc:${name}`, op: "rpc", payload: args });
        // Admin functions: a test supplies handlers with fake.adminRpc[name] = args => data.
        // Like the server, they refuse unless the user is an admin at aal2.
        if (name === "am_i_admin") return { data: !!(session && adminIds.has(session.user.id)), error: null };
        if (name === "is_admin") return { data: !!(mfa.aal === "aal2" && session && adminIds.has(session.user.id)), error: null };
        if (name.startsWith("admin_")) {
          if (!(mfa.aal === "aal2" && session && adminIds.has(session.user.id))) return rpcErr("42501", "admin only");
          const h = adminRpc[name];
          if (!h) return { data: null, error: { message: `unknown rpc ${name}` } };
          try { return { data: h(args), error: null }; } catch (e) { return rpcErr("22023", e.message); }
        }
        // 20261214000300: the seller's one-time tier toast (returns the level once, then null).
        if (name === "take_tier_toast") {
          const me = session && db.profiles.find(p => p.id === session.user.id);
          const v = me?.tier_toast ?? null; if (me) me.tier_toast = null;
          return { data: v, error: null };
        }
        if (name === "place_order") return placeOrder(args);
        // 20261214000400: dates (today to +21) on which a kitchen has reached its daily limit.
        if (name === "kitchen_full_dates") {
          const out = {};
          for (const id of (args?.kitchens || []).slice(0, 20)) {
            const k = db.profiles.find(p => p.id === id);
            if (!k || k.daily_limit == null) continue;
            const counts = {};
            db.orders.filter(o => o.seller_id === id && o.fulfil_date && o.status !== "cancelled").forEach(o => { counts[o.fulfil_date] = (counts[o.fulfil_date] || 0) + 1; });
            const full = Object.keys(counts).filter(d => counts[d] >= k.daily_limit).sort();
            if (full.length) out[id] = full;
          }
          return { data: out, error: null };
        }
        if (name === "set_order_status") return setOrderStatus(args);
        if (name === "report_issue") return reportIssue(args);
        if (name === "resolve_dispute") return resolveDispute(args);
        if (name === "request_account_deletion") {
          if (!session) return { data: null, error: { code: "28000", message: "sign in required" } };
          const reqs = db.account_deletion_requests || (db.account_deletion_requests = []);
          if (!reqs.some(r => r.user_id === session.user.id)) reqs.push({ user_id: session.user.id, requested_at: new Date().toISOString() });
          // 20261209000100: a pending request hides the shop.
          const me = db.profiles.find(p => p.id === session.user.id); if (me) me.shop_hidden = true;
          return { data: reqs.find(r => r.user_id === session.user.id).requested_at, error: null };
        }
        if (name === "my_account_deletion_request") {
          if (!session) return rpcErr("28000", "sign in required");
          return { data: (db.account_deletion_requests || []).find(r => r.user_id === session.user.id)?.requested_at ?? null, error: null };
        }
        if (name === "cancel_account_deletion") {
          if (!session) return rpcErr("28000", "sign in required");
          const before = (db.account_deletion_requests || []).length;
          db.account_deletion_requests = (db.account_deletion_requests || []).filter(r => r.user_id !== session.user.id);
          const me = db.profiles.find(p => p.id === session.user.id); if (me) me.shop_hidden = false;
          return { data: db.account_deletion_requests.length < before, error: null };
        }
        if (name === "declare_council") {
          if (!session) return rpcErr("28000", "sign in required");
          const p = db.profiles.find(r => r.id === session.user.id);
          if (!p) return rpcErr("P0002", "profile not found");
          p.council_declared_at ??= new Date().toISOString();
          return { data: p.council_declared_at, error: null };
        }
        if (name !== "get_my_profile") return { data: null, error: { message: `unknown rpc ${name}` } };
        const rows = session ? db.profiles.filter(p => p.id === session.user.id) : [];
        return { data: maybe ? rows[0] ?? null : rows, error: null };
      };
      const r = { maybeSingle() { maybe = true; return r; }, single() { maybe = true; return r; }, then(res, rej) { return Promise.resolve(run()).then(res, rej); } };
      return r;
    }),
    auth: {
      getSession: async () => ({ data: { session } }),
      onAuthStateChange: cb => { authListeners.add(cb); return { data: { subscription: { unsubscribe: () => authListeners.delete(cb) } } }; },
      signInWithPassword: vi.fn(async () => ({ error: null })),
      signUp: vi.fn(async () => ({ error: null })),
      signInWithOAuth: vi.fn(async () => ({ error: null })),
      signOut: vi.fn(async () => { await new Promise(r => setTimeout(r, 0)); session = null; authListeners.forEach(cb => cb("SIGNED_OUT", null)); }),
      resetPasswordForEmail: vi.fn(async () => ({ error: null })),
      resend: vi.fn(async () => ({ error: null })),
      updateUser: vi.fn(async () => ({ error: null })),
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: mfa.aal, nextLevel: mfa.factors.some(f => f.status === "verified") ? "aal2" : mfa.aal }, error: null }),
        listFactors: async () => ({ data: { all: mfa.factors, totp: mfa.factors.filter(f => f.status === "verified") }, error: null }),
        enroll: vi.fn(async () => { const f = { id: `factor-${mfa.factors.length + 1}`, factor_type: "totp", status: "unverified" }; mfa.factors.push(f); return { data: { id: f.id, totp: { qr_code: "data:image/svg+xml;utf8,<svg/>", secret: "SECRETKEY" } }, error: null }; }),
        unenroll: vi.fn(async ({ factorId }) => { mfa.factors = mfa.factors.filter(f => f.id !== factorId); return { error: null }; }),
        challengeAndVerify: vi.fn(async ({ factorId, code }) => {
          if (mfa.ipMismatch > 0) { mfa.ipMismatch--; return { data: null, error: { code: "mfa_ip_address_mismatch", message: "Challenge and verify IP addresses mismatch." } }; }
          if (code !== mfa.code) return { data: null, error: { message: "Invalid TOTP code entered" } };
          const f = mfa.factors.find(x => x.id === factorId);
          if (f) f.status = "verified";
          mfa.aal = "aal2";
          return { data: {}, error: null };
        }),
      },
    },
    functions: { invoke: vi.fn(async () => ({ data: {}, error: null })) },
    storage: { from: () => ({ upload: vi.fn(async () => ({ error: null })), createSignedUrls: async ps => ({ data: ps.map(p => ({ path: p, signedUrl: `https://signed.test/${p}`, error: null })), error: null }), getPublicUrl: p => ({ data: { publicUrl: `https://cdn.test/${p}` } }), remove: async () => ({}) }), createBucket: async () => ({}) },
  };

  return {
    client, db, calls, mfa, adminIds, adminRpc,
    /** Make every `op` on `table` fail, as a dropped connection would; `fix` undoes it. */
    fail(table, op) { failing.add(`${table}.${op}`); },
    fix(table, op) { failing.delete(`${table}.${op}`); },
    signIn(user) { session = { user }; },
    /** Fire an auth event (e.g. TOKEN_REFRESHED) to every onAuthStateChange listener. */
    emitAuth(event) { authListeners.forEach(cb => cb(event, session)); },
    writes: (table, op) => calls.filter(c => c.table === table && (!op || c.op === op)),
  };
}
