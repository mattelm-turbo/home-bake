// In-memory stand-in for the Supabase client, so App.jsx can be rendered in tests
// without a network. Every query is recorded in `calls` so tests can assert on what
// the app tried to write.
import { vi } from "vitest";

export function createFakeSupabase(initial = {}) {
  const db = structuredClone({ profiles: [], menu_items: [], gallery_images: [], reviews: [], orders: [],
    order_items: [], messages: [], notification_prefs: [], disputes: [], ...initial });
  const calls = [];
  let session = null;
  const authListeners = new Set();
  let nextId = 1;

  function query(table) {
    const st = { table, op: "select", filters: [], payload: null, single: false, head: false };
    const run = () => {
      calls.push({ table: st.table, op: st.op, payload: st.payload, filters: st.filters });
      const rows = db[st.table] || (db[st.table] = []);
      const match = r => st.filters.every(([k, v, kind]) => kind === "in" ? v.includes(r[k]) : r[k] === v);
      if (st.op === "insert") {
        const items = (Array.isArray(st.payload) ? st.payload : [st.payload]).map(p => ({ id: `id-${nextId++}`, created_at: new Date().toISOString(), active: true, ...p }));
        rows.push(...items);
        return { data: st.single ? items[0] : items, error: null };
      }
      if (st.op === "upsert") {
        const p = st.payload; const i = rows.findIndex(r => r.id === p.id);
        if (i > -1) rows[i] = { ...rows[i], ...p }; else rows.push({ created_at: new Date().toISOString(), ...p });
        return { data: p, error: null };
      }
      if (st.op === "update") { rows.filter(match).forEach(r => Object.assign(r, st.payload)); return { data: null, error: null }; }
      if (st.op === "delete") { db[st.table] = rows.filter(r => !match(r)); return { data: null, error: null }; }
      let out = rows.filter(match).map(r => {
        if (st.table !== "profiles") return { ...r };
        return { ...r, menu_items: db.menu_items.filter(m => m.seller_id === r.id), gallery_images: db.gallery_images.filter(g => g.seller_id === r.id) };
      });
      if (st.head) return { count: out.length, data: null, error: null };
      if (st.single) return out[0] ? { data: out[0], error: null } : { data: null, error: { message: "no rows" } };
      return { data: out, error: null };
    };
    const b = {
      select(_c, opts) { if (st.op === "select" && opts?.head) st.head = true; return b; },
      insert(p) { st.op = "insert"; st.payload = p; return b; },
      upsert(p) { st.op = "upsert"; st.payload = p; return b; },
      update(p) { st.op = "update"; st.payload = p; return b; },
      delete() { st.op = "delete"; return b; },
      eq(k, v) { st.filters.push([k, v]); return b; },
      in(k, v) { st.filters.push([k, v, "in"]); return b; },
      or() { return b; }, order() { return b; },
      single() { st.single = true; return b; },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); },
    };
    return b;
  }

  const client = {
    from: query,
    auth: {
      getSession: async () => ({ data: { session } }),
      onAuthStateChange: cb => { authListeners.add(cb); return { data: { subscription: { unsubscribe: () => authListeners.delete(cb) } } }; },
      signInWithPassword: vi.fn(async () => ({ error: null })),
      signUp: vi.fn(async () => ({ error: null })),
      signInWithOAuth: vi.fn(async () => ({ error: null })),
      signOut: vi.fn(async () => { session = null; authListeners.forEach(cb => cb("SIGNED_OUT", null)); }),
      resetPasswordForEmail: vi.fn(async () => ({ error: null })),
    },
    functions: { invoke: vi.fn(async () => ({ data: {}, error: null })) },
    storage: { from: () => ({ upload: async () => ({ error: null }), getPublicUrl: p => ({ data: { publicUrl: `https://cdn.test/${p}` } }), remove: async () => ({}) }), createBucket: async () => ({}) },
  };

  return {
    client, db, calls,
    signIn(user) { session = { user }; },
    /** Fire an auth event (e.g. TOKEN_REFRESHED) to every onAuthStateChange listener. */
    emitAuth(event) { authListeners.forEach(cb => cb(event, session)); },
    writes: (table, op) => calls.filter(c => c.table === table && (!op || c.op === op)),
  };
}
