import { describe, it, expect, vi } from 'vitest'
import { createHandler, type Admin, type CancelledOrder } from '../supabase/functions/delete-account/handler.ts'

const USER = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const ORDER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SERVICE = 'service-token'

function fakeAdmin(over: Partial<Admin> = {}, cancelled: CancelledOrder[] = [{ order_id: ORDER, buyer_id: USER, seller_id: OTHER, method: 'pickup' }]) {
  const calls: string[] = []
  const admin: Admin = {
    getPendingRequest: async () => '2026-12-01T00:00:00Z',
    getPerson: async id => (id === USER ? { email: 'leaving@example.com', name: 'Lee Leaving' } : { email: 'ann@example.com', name: "Ann's Kitchen" }),
    wantsOrderEmails: async () => null,
    listOpenOrders: async () => [{ id: ORDER, status: 'pending', role: 'buyer' }],
    processDeletion: vi.fn(async () => { calls.push('process'); return cancelled }),
    listFiles: async () => [{ bucket: 'gallery', path: `${USER}/1.jpg` }],
    removeFiles: vi.fn(async () => { calls.push('remove') }),
    deleteAuthUser: vi.fn(async () => { calls.push('delete') }),
    ...over,
  }
  return { admin, calls }
}

function setup({ admin = fakeAdmin().admin, from = 'HomeBaked <n@example.com>', fetchImpl = vi.fn(async () => new Response('{"id":"em"}', { status: 200 })) } = {}) {
  const handler = createHandler({ admin, isServiceRole: t => t === SERVICE, apiKey: 'k', from, appUrl: 'https://home-bake.pages.dev', fetchImpl })
  const call = (body: unknown, token: string | null = SERVICE) => handler(new Request('https://fn.local/delete-account', {
    method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body),
  }))
  return { handler, call, fetchImpl }
}

describe('delete-account', () => {
  it('refuses anyone but the service role (403) and changes nothing', async () => {
    const { admin } = fakeAdmin()
    const t = setup({ admin })
    expect((await t.call({ user_id: USER, confirm: true }, null)).status).toBe(403)
    expect((await t.call({ user_id: USER, confirm: true }, 'a-user-jwt')).status).toBe(403) // no admin path configured
    expect(admin.processDeletion).not.toHaveBeenCalled()
    expect(admin.deleteAuthUser).not.toHaveBeenCalled()
  })

  it('needs a uuid', async () => {
    expect((await setup().call({ user_id: 'nope' })).status).toBe(400)
  })

  it('refuses a user with no pending request (409)', async () => {
    const { admin } = fakeAdmin({ getPendingRequest: async () => null })
    const t = setup({ admin })
    const res = await t.call({ user_id: USER, confirm: true })
    expect(res.status).toBe(409)
    expect(admin.deleteAuthUser).not.toHaveBeenCalled()
  })

  it('without confirm, only reports what would happen', async () => {
    const { admin } = fakeAdmin()
    const t = setup({ admin })
    const res = await t.call({ user_id: USER })
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body).toMatchObject({ dry_run: true, user: { email: 'leaving@example.com' }, open_orders_to_cancel: [{ id: ORDER }], files_to_remove: 1 })
    expect(admin.processDeletion).not.toHaveBeenCalled()
    expect(admin.removeFiles).not.toHaveBeenCalled()
    expect(admin.deleteAuthUser).not.toHaveBeenCalled()
    expect(t.fetchImpl).not.toHaveBeenCalled()
  })

  it('"confirm" must be exactly true', async () => {
    const { admin } = fakeAdmin()
    await setup({ admin }).call({ user_id: USER, confirm: 'true' })
    expect(admin.deleteAuthUser).not.toHaveBeenCalled()
  })

  it('on confirm: processes, deletes the user, then emails the other person and removes files', async () => {
    const { admin, calls } = fakeAdmin()
    const t = setup({ admin })
    const res = await t.call({ user_id: USER, confirm: true })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ deleted: true, cancelled_orders: 1, files_removed: 1 })
    expect(calls).toEqual(['process', 'delete', 'remove'])
    const sent = JSON.parse((t.fetchImpl.mock.calls[0][1] as RequestInit).body as string)
    expect(sent.to).toBe('ann@example.com') // the seller, not the deleted buyer
    expect(sent.subject).toBe('Order cancelled — HomeBaked')
    expect(sent.html).toContain('The buyer has closed their HomeBaked account')
  })

  it('a deleted seller: the buyer is told, with the escaped baker name', async () => {
    const { admin } = fakeAdmin({ getPerson: async id => (id === OTHER ? { email: 'buyer@example.com', name: 'B' } : { email: 'x@example.com', name: '<b>Evil</b>' }) },
      [{ order_id: ORDER, buyer_id: OTHER, seller_id: USER, method: 'pickup' }])
    const t = setup({ admin })
    await t.call({ user_id: USER, confirm: true })
    const sent = JSON.parse((t.fetchImpl.mock.calls[0][1] as RequestInit).body as string)
    expect(sent.to).toBe('buyer@example.com')
    expect(sent.html).toContain('&lt;b&gt;Evil&lt;/b&gt; has closed their HomeBaked account')
  })

  it('respects the other person opting out of order emails, and a missing sender', async () => {
    const { admin } = fakeAdmin({ wantsOrderEmails: async () => false })
    const t = setup({ admin })
    const body = await (await t.call({ user_id: USER, confirm: true })).json()
    expect(body.emails).toEqual([{ order_id: ORDER, skipped: 'opted_out' }])
    expect(t.fetchImpl).not.toHaveBeenCalled()
    const t2 = setup({ from: '' })
    expect((await (await t2.call({ user_id: USER, confirm: true })).json()).emails).toEqual([{ order_id: ORDER, skipped: 'no_sender' }])
  })

  it('a failed email does not stop the deletion', async () => {
    const { admin } = fakeAdmin()
    const t = setup({ admin, fetchImpl: vi.fn(async () => { throw new Error('network') }) })
    const res = await t.call({ user_id: USER, confirm: true })
    expect(res.status).toBe(200)
    expect(admin.deleteAuthUser).toHaveBeenCalledWith(USER)
  })

  it('if deleting the user fails, nobody is emailed and no file is removed (D-4)', async () => {
    const { admin } = fakeAdmin({ deleteAuthUser: vi.fn(async () => { throw new Error('23503') }) })
    const t = setup({ admin })
    const res = await t.call({ user_id: USER, confirm: true })
    expect(res.status).toBe(500)
    expect(await res.json()).toMatchObject({ cancelled_order_ids: [ORDER] })
    expect(t.fetchImpl).not.toHaveBeenCalled()
    expect(admin.removeFiles).not.toHaveBeenCalled()
  })

  it('a file removal failure after the delete is reported, not hidden', async () => {
    const { admin } = fakeAdmin({ removeFiles: vi.fn(async () => { throw new Error('storage') }) })
    const res = await setup({ admin }).call({ user_id: USER, confirm: true })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ deleted: true, files_removed: 0, files_error: expect.stringMatching(/could not be removed/) })
  })

  it('stops before deleting the user if processing fails (500)', async () => {
    const { admin } = fakeAdmin({ processDeletion: vi.fn(async () => { throw new Error('db') }) })
    const res = await setup({ admin }).call({ user_id: USER, confirm: true })
    expect(res.status).toBe(500)
    expect(admin.deleteAuthUser).not.toHaveBeenCalled()
  })
})

describe('delete-account, admin path (Admin Dashboard)', () => {
  const REASON = 'user asked by email to delete'
  function adminSetup({ isAdmin = true } = {}) {
    const { admin, calls } = fakeAdmin()
    const caller = {
      isAdmin: vi.fn(async () => isAdmin),
      processDeletion: vi.fn(async () => { calls.push('admin-process'); return [{ order_id: ORDER, buyer_id: USER, seller_id: OTHER, method: 'pickup' }] }),
    }
    const handler = createHandler({ admin, isServiceRole: t => t === SERVICE, asCaller: () => caller, apiKey: 'k', from: 'HomeBaked <n@example.com>', fetchImpl: vi.fn(async () => new Response('{}', { status: 200 })) })
    const call = (body: unknown) => handler(new Request('https://fn.local/delete-account', { method: 'POST', headers: { Authorization: 'Bearer admin-jwt' }, body: JSON.stringify(body) }))
    return { admin, caller, calls, call }
  }

  it('refuses a signed-in user who is not an admin', async () => {
    const t = adminSetup({ isAdmin: false })
    expect((await t.call({ user_id: USER, confirm: true, reason: REASON })).status).toBe(403)
    expect(t.caller.processDeletion).not.toHaveBeenCalled()
    expect(t.admin.deleteAuthUser).not.toHaveBeenCalled()
  })

  it("an admin's dry run shows no email address", async () => {
    const t = adminSetup()
    const body = await (await t.call({ user_id: USER })).json()
    expect(body.dry_run).toBe(true)
    expect(body.user.email).toBeUndefined()
    expect(JSON.stringify(body)).not.toMatch(/@example.com/)
  })

  it('needs a 10-500 character reason to confirm', async () => {
    const t = adminSetup()
    expect((await t.call({ user_id: USER, confirm: true, reason: 'short' })).status).toBe(400)
    expect(t.caller.processDeletion).not.toHaveBeenCalled()
  })

  it('runs the database part as the admin (audited), never as the service role, then deletes', async () => {
    const t = adminSetup()
    const res = await t.call({ user_id: USER, confirm: true, reason: REASON })
    expect(res.status).toBe(200)
    expect(t.caller.processDeletion).toHaveBeenCalledWith(USER, REASON)
    expect(t.admin.processDeletion).not.toHaveBeenCalled()
    expect(t.calls.slice(0, 2)).toEqual(['admin-process', 'delete'])
  })
})
