import { describe, it, expect } from 'vitest'
import { notify } from '../src/lib/email.js'
import { fakeSupabase } from './fakeSupabase.js'

// Template and opt-out tests moved with the logic to the edge function:
// see tests/email-templates.test.ts and tests/send-notification.test.ts.

describe('notify', () => {
  it('invokes send-notification with only the event type and ids', async () => {
    const sb = fakeSupabase()
    const r = await notify(sb, 'new_order', { order_id: 'o1' })
    expect(sb.invokes).toEqual([{ name: 'send-notification', body: { type: 'new_order', order_id: 'o1' } }])
    expect(r.ok).toBe(true)
  })

  it('never throws, even if the edge function call throws', async () => {
    const sb = fakeSupabase(undefined, () => { throw new Error('network down') })
    await expect(notify(sb, 'new_order', { order_id: 'o1' })).resolves.toMatchObject({ ok: false })
    expect(console.error).toHaveBeenCalled()
  })

  // Was KNOWN BUG (item 12): reports an edge-function error response (currently logged as a normal response)
  it('reports an edge-function error response', async () => {
    const sb = fakeSupabase(undefined, () => ({ data: null, error: new Error('Edge Function returned a non-2xx status code') }))
    const r = await notify(sb, 'new_order', { order_id: 'o1' })
    expect(r.ok).toBe(false)
    expect(console.error).toHaveBeenCalled()
  })
})
