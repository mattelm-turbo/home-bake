import { describe, it, expect, vi } from 'vitest'
import { createHandler, type Caller, type Service } from '../supabase/functions/admin-account/handler.ts'

const USER = '11111111-1111-4111-8111-111111111111'
const REASON = 'selling unsafe food'

function setup({ admin = true, setSuspended = vi.fn(async () => ({ changed: true })), ban = vi.fn(async () => {}) } = {}) {
  const caller: Caller = { isAdmin: vi.fn(async () => admin), setSuspended }
  const service: Service = { setSignInBan: ban }
  const handler = createHandler({ asCaller: () => caller, service })
  const call = (body: unknown, token: string | null = 'admin-jwt', origin?: string) => handler(new Request('https://fn.local/admin-account', {
    method: 'POST', headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(origin ? { Origin: origin } : {}) }, body: JSON.stringify(body),
  }))
  return { call, caller, setSuspended, ban, handler }
}

describe('admin-account', () => {
  it('refuses with no token (401) and a non-admin (403), and changes nothing', async () => {
    const t = setup({ admin: false })
    expect((await t.call({ action: 'suspend', user_id: USER, reason: REASON }, null)).status).toBe(401)
    expect((await t.call({ action: 'suspend', user_id: USER, reason: REASON })).status).toBe(403)
    expect(t.setSuspended).not.toHaveBeenCalled()
    expect(t.ban).not.toHaveBeenCalled()
  })

  it('treats an is_admin error as not an admin', async () => {
    const t = setup()
    t.caller.isAdmin = async () => { throw new Error('jwt expired') }
    expect((await t.call({ action: 'suspend', user_id: USER, reason: REASON })).status).toBe(403)
  })

  it('checks action, user id and reason length before touching anything', async () => {
    const t = setup()
    expect((await t.call({ action: 'delete', user_id: USER, reason: REASON })).status).toBe(400)
    expect((await t.call({ action: 'suspend', user_id: 'nope', reason: REASON })).status).toBe(400)
    expect((await t.call({ action: 'suspend', user_id: USER, reason: 'short' })).status).toBe(400)
    expect((await t.call({ action: 'suspend', user_id: USER, reason: 'x'.repeat(501) })).status).toBe(400)
    expect(t.setSuspended).not.toHaveBeenCalled()
  })

  it('suspends in the database as the caller, then bans sign-in', async () => {
    const t = setup()
    const res = await t.call({ action: 'suspend', user_id: USER, reason: `  ${REASON}  ` })
    expect(res.status).toBe(200)
    expect(t.setSuspended).toHaveBeenCalledWith(USER, true, REASON)
    expect(t.ban).toHaveBeenCalledWith(USER, true)
  })

  it('unsuspends and lifts the ban', async () => {
    const t = setup()
    expect((await t.call({ action: 'unsuspend', user_id: USER, reason: 'checked and cleared' })).status).toBe(200)
    expect(t.ban).toHaveBeenCalledWith(USER, false)
  })

  it('does not ban when the database refuses (e.g. the target is an admin)', async () => {
    const t = setup({ setSuspended: vi.fn(async () => { throw new Error("admins can't be the target of an admin action") }) })
    const res = await t.call({ action: 'suspend', user_id: USER, reason: REASON })
    expect(res.status).toBe(400)
    expect(t.ban).not.toHaveBeenCalled()
  })

  it('says so when the ban fails, so it can be retried', async () => {
    const t = setup({ ban: vi.fn(async () => { throw new Error('auth down') }) })
    const res = await t.call({ action: 'suspend', user_id: USER, reason: REASON })
    expect(res.status).toBe(500)
    expect((await res.json()).error).toMatch(/Try again/)
  })

  it('answers CORS only for our sites', async () => {
    const t = setup()
    const pre = await t.handler(new Request('https://fn.local/admin-account', { method: 'OPTIONS', headers: { Origin: 'https://dev.home-bake.pages.dev' } }))
    expect(pre.headers.get('Access-Control-Allow-Origin')).toBe('https://dev.home-bake.pages.dev')
    const evil = await t.call({ action: 'suspend', user_id: USER, reason: REASON }, 'admin-jwt', 'https://evil.example')
    expect(evil.headers.get('Access-Control-Allow-Origin')).toBe('https://home-bake.pages.dev')
  })
})
