// Minimal in-memory stand-in for the supabase-js client.
//
// Every query is recorded in `calls` as
//   { table, op: 'select'|'insert'|'update', payload, columns, filters, single }
// (op may also be 'delete') and answered by `respond(query)`, which returns { data, error } (default: { data: null, error: null }).
// rpc(name, args) is recorded as { table: 'rpc:<name>', op: 'rpc', payload: args } and
// answered the same way.
// Edge function calls are recorded in `invokes` and answered by `onInvoke`.
//
//   const sb = fakeSupabase(q => q.table === 'orders' && q.op === 'insert' ? { data: { id: 'o1' } } : undefined)

export const NO_ROWS = { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' }

export function fakeSupabase(respond = () => undefined, onInvoke = () => ({ data: { id: 'email_1' }, error: null })) {
  const calls = []
  const invokes = []

  const from = table => {
    const q = { table, op: 'select', payload: undefined, columns: undefined, filters: {}, single: false }
    const builder = {
      insert(p) { q.op = 'insert'; q.payload = p; return builder },
      update(p) { q.op = 'update'; q.payload = p; return builder },
      delete() { q.op = 'delete'; return builder },
      select(c) { if (q.op === 'select') q.columns = c; return builder },
      eq(k, v) { q.filters[k] = v; return builder },
      in(k, v) { q.filters[k] = v; return builder },
      single() { q.single = true; return builder },
      then(resolve, reject) {
        calls.push(q)
        return Promise.resolve()
          .then(() => respond(q) ?? { data: null, error: null })
          .then(r => ({ data: null, error: null, ...r }))
          .then(resolve, reject)
      },
    }
    return builder
  }

  const rpc = (name, args) => {
    const q = { table: `rpc:${name}`, op: 'rpc', payload: args, columns: undefined, filters: {}, single: false }
    calls.push(q)
    return Promise.resolve()
      .then(() => respond(q) ?? { data: null, error: null })
      .then(r => ({ data: null, error: null, ...r }))
  }

  return {
    from,
    rpc,
    functions: {
      invoke: async (name, opts) => {
        invokes.push({ name, ...opts })
        return onInvoke(name, opts)
      },
    },
    calls,
    invokes,
    // Helpers for assertions
    find: (table, op) => calls.filter(c => c.table === table && c.op === op),
    emailsTo: to => invokes.filter(i => i.body.to === to),
  }
}
