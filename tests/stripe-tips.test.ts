import { describe, it, expect, vi } from 'vitest'
import { createHmac } from 'node:crypto'
import { createHandler, UserError, type Db } from '../supabase/functions/stripe-tips/handler.ts'
import { createHandler as createWebhook } from '../supabase/functions/stripe-webhook/handler.ts'
import { stripeClient, StripeError, toForm, validSignature } from '../supabase/functions/_shared/stripe.ts'

const USER = '11111111-1111-4111-8111-111111111111'
const ORDER = '22222222-2222-4222-8222-222222222222'
const TIP = '33333333-3333-4333-8333-333333333333'

function setup(over: Partial<Db> = {}, replies: Record<string, unknown> = {}, on = true) {
  const db: Db = {
    user: vi.fn(async t => t === 'jwt' ? { id: USER, email: 'b@test.dev' } : null),
    canSell: vi.fn(async () => true),
    account: vi.fn(async () => null),
    saveAccount: vi.fn(async (_s, a) => a),
    syncAccount: vi.fn(async () => {}),
    openTip: vi.fn(async () => null),
    expireTip: vi.fn(async () => {}),
    startTip: vi.fn(async () => ({ id: TIP, account: 'acct_1', sellerName: 'Nell' })),
    attachSession: vi.fn(async () => true),
    ...over,
  }
  const stripe = vi.fn(async (method: string, path: string) => {
    const r = replies[`${method} ${path}`]
    if (r instanceof Error) throw r
    return r ?? {}
  })
  const handler = createHandler({ db, stripe: on ? stripe : null, now: () => 1_000_000_000 })
  const call = async (body: unknown, token: string | null = 'jwt', origin = 'https://dev.home-bake.pages.dev') => {
    const res = await handler(new Request('https://fn.local/stripe-tips', { method: 'POST', headers: { Origin: origin, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }))
    return { status: res.status, body: await res.json(), res }
  }
  return { db, stripe, call }
}
const SESSION = { 'POST /checkout/sessions': { id: 'cs_1', url: 'https://checkout.stripe.com/c/1' } }
const checkout = { action: 'checkout', order_id: ORDER, amount_cents: 500 }

describe('stripe-tips', () => {
  it('needs a signed-in user', async () => {
    const t = setup()
    expect((await t.call(checkout, null)).status).toBe(401)
    expect((await t.call(checkout, 'bad')).status).toBe(401)
    expect(t.stripe).not.toHaveBeenCalled()
  })

  it('says tips are not switched on when there is no Stripe key', async () => {
    const t = setup({}, {}, false)
    expect((await t.call({ action: 'status' })).body).toEqual({ configured: false })
  })

  it('charges the baker\'s own account, so Stripe\'s fee comes out of the tip, and HomeBaked takes nothing', async () => {
    const t = setup({}, SESSION)
    const r = await t.call(checkout)
    expect(r.body).toEqual({ url: 'https://checkout.stripe.com/c/1' })
    const [, , params, options] = t.stripe.mock.calls[0] as unknown as [string, string, Record<string, any>, Record<string, string>]
    expect(options).toEqual({ account: 'acct_1', idempotencyKey: `tip-${TIP}` })
    expect(params.line_items[0].price_data).toMatchObject({ currency: 'aud', unit_amount: 500 })
    expect(JSON.stringify(params)).not.toMatch(/application_fee|transfer_data/)
    expect(params.success_url).toBe('https://dev.home-bake.pages.dev/account?tip=thanks')
    expect(t.db.attachSession).toHaveBeenCalledWith(TIP, 'cs_1')
  })

  it('refuses bad amounts and order ids before touching anything', async () => {
    const t = setup()
    for (const amount_cents of [499, 10001, 500.5, '500', null]) expect((await t.call({ ...checkout, amount_cents })).status).toBe(400)
    expect((await t.call({ ...checkout, order_id: 'x' })).status).toBe(400)
    expect((await t.call({ action: 'payout' })).status).toBe(400)
    expect(t.db.startTip).not.toHaveBeenCalled()
  })

  it('passes on the database\'s reason when a tip isn\'t allowed', async () => {
    const t = setup({ startTip: async () => { throw new UserError('You can tip once the order is completed') } })
    const r = await t.call(checkout)
    expect(r.status).toBe(409)
    expect(r.body.error).toBe('You can tip once the order is completed')
    expect(t.stripe).not.toHaveBeenCalled()
  })

  it('closes an unfinished payment page before opening a new one', async () => {
    const t = setup({ openTip: async () => ({ id: 'old', session: 'cs_old', account: 'acct_1' }) }, { ...SESSION, 'GET /checkout/sessions/cs_old': { status: 'open' } })
    expect((await t.call(checkout)).status).toBe(200)
    expect(t.stripe.mock.calls.map(c => c[1])).toEqual(['/checkout/sessions/cs_old', '/checkout/sessions/cs_old/expire', '/checkout/sessions'])
    expect(t.db.expireTip).toHaveBeenCalledWith('old')
  })

  it('never starts a second payment when the first went through', async () => {
    const t = setup({ openTip: async () => ({ id: 'old', session: 'cs_old', account: 'acct_1' }) }, { 'GET /checkout/sessions/cs_old': { status: 'complete' } })
    expect((await t.call(checkout)).status).toBe(409)
    expect(t.db.startTip).not.toHaveBeenCalled()
  })

  it('releases the tip when Stripe fails, and hides Stripe\'s error from the buyer', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const t = setup({}, { 'POST /checkout/sessions': new StripeError(400, 'x', 'secret detail') })
    const r = await t.call(checkout)
    expect(r.status).toBe(502)
    expect(JSON.stringify(r.body)).not.toContain('secret detail')
    expect(t.db.expireTip).toHaveBeenCalledWith(TIP)
    quiet.mockRestore()
  })

  it('makes the baker one account that pays its own fees, with Stripe carrying losses', async () => {
    const t = setup({}, { 'POST /accounts': { id: 'acct_new' }, 'POST /account_links': { url: 'https://connect.stripe.com/s/1' } })
    expect((await t.call({ action: 'onboard' }, 'jwt', 'https://evil.test')).body.url).toBe('https://connect.stripe.com/s/1')
    const calls = t.stripe.mock.calls as unknown as [string, string, Record<string, any>][]
    expect(calls[0][2].controller).toEqual({ fees: { payer: 'account' }, losses: { payments: 'stripe' }, requirement_collection: 'stripe', stripe_dashboard: { type: 'full' } })
    expect(t.stripe.mock.calls[0][3 as never]).toEqual({ idempotencyKey: `acct-${USER}` })
    expect(calls[1][2]).toMatchObject({ account: 'acct_new', return_url: 'https://home-bake.pages.dev/sell' })
    const again = setup({ account: async () => 'acct_1' }, { 'POST /account_links': { url: 'https://connect.stripe.com/s/2' } })
    await again.call({ action: 'onboard' })
    expect(again.stripe.mock.calls.map(c => c[1])).toEqual(['/account_links'])
  })

  it('refuses set-up for someone who can\'t sell', async () => {
    const t = setup({ canSell: async () => false })
    expect((await t.call({ action: 'onboard' })).status).toBe(403)
    expect(t.stripe).not.toHaveBeenCalled()
  })

  it('status reads the account from Stripe and saves it', async () => {
    const t = setup({ account: async () => 'acct_1' }, { 'GET /accounts/acct_1': { charges_enabled: true, details_submitted: true } })
    expect((await t.call({ action: 'status' })).body).toMatchObject({ started: true, ready: true })
    expect(t.db.syncAccount).toHaveBeenCalledWith('acct_1', true, true)
  })
})

describe('Stripe client', () => {
  it('encodes nested fields and sends the account header', async () => {
    expect(toForm({ a: { b: [{ c: 1 }] }, d: undefined }).toString()).toBe('a%5Bb%5D%5B0%5D%5Bc%5D=1')
    const f = vi.fn(async () => new Response('{"id":"x"}'))
    await stripeClient('sk_test_x', f as unknown as typeof fetch)('GET', '/p', { expand: ['q'] }, { account: 'acct_1' })
    const [url, init] = f.mock.calls[0] as unknown as [string, { headers: Record<string, string> }]
    expect(url).toBe('https://api.stripe.com/v1/p?expand%5B0%5D=q')
    expect(init.headers['Stripe-Account']).toBe('acct_1')
  })
})

describe('stripe-webhook', () => {
  const SECRET = 'whsec_test'
  const NOW = 1_700_000_000_000
  const sign = (body: string, t = NOW / 1000, secret = SECRET) => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`
  const paid = { type: 'checkout.session.completed', account: 'acct_1', livemode: false, data: { object: { id: 'cs_1', payment_status: 'paid', payment_intent: 'pi_1', amount_total: 500, currency: 'aud', metadata: { tip_id: TIP } } } }
  function hook(bt: unknown = { fee: 39, net: 461 }) {
    const db = { tipPaid: vi.fn(async (): Promise<{ session: string; account: string }[]> => []), tipExpired: vi.fn(async () => {}), tipFee: vi.fn(async () => {}), tipRefunded: vi.fn(async () => {}), syncAccount: vi.fn(async () => {}), accountRemoved: vi.fn(async () => {}) }
    const stripe = vi.fn(async () => ({ latest_charge: { balance_transaction: bt } }))
    const handler = createWebhook({ db, stripe, secret: SECRET, live: false, now: () => NOW })
    const send = (event: unknown, header?: string) => { const body = JSON.stringify(event); return handler(new Request('https://fn.local/', { method: 'POST', headers: { 'Stripe-Signature': header ?? sign(body) }, body })) }
    return { db, send, stripe }
  }

  it('refuses a forged, old or missing signature', async () => {
    const h = hook(), body = JSON.stringify(paid)
    expect((await h.send(paid, sign(body, NOW / 1000, 'whsec_other'))).status).toBe(400)
    expect((await h.send(paid, sign(body, NOW / 1000 - 301))).status).toBe(400)
    expect((await h.send(paid, sign(body + ' '))).status).toBe(400)
    expect((await h.send(paid, '')).status).toBe(400)
    expect(await validSignature(body, sign(body), '', NOW)).toBe(false)
    expect(h.db.tipPaid).not.toHaveBeenCalled()
  })

  it('marks a paid tip with Stripe\'s fee and what the baker receives', async () => {
    const h = hook()
    expect((await h.send(paid)).status).toBe(200)
    expect(h.db.tipPaid).toHaveBeenCalledWith({ tip: TIP, session: 'cs_1', account: 'acct_1', amount: 500, currency: 'aud', intent: 'pi_1', fee: 39, net: 461 })
  })

  it('still records the tip when the fee isn\'t known yet, then fills it in', async () => {
    const h = hook('txn_1')
    await h.send(paid)
    expect(h.db.tipPaid).toHaveBeenCalledWith(expect.objectContaining({ fee: null, net: null }))
    const later = hook()
    await later.send({ type: 'charge.updated', account: 'acct_1', livemode: false, data: { object: { payment_intent: 'pi_1', balance_transaction: 'txn_1' } } })
    expect(later.db.tipFee).toHaveBeenCalledWith('pi_1', 'acct_1', 39, 461)
  })

  it('ignores unpaid sessions, the other mode and events with no baker account', async () => {
    const h = hook()
    await h.send({ ...paid, livemode: true })
    await h.send({ ...paid, account: undefined })
    await h.send({ ...paid, data: { object: { ...paid.data.object, payment_status: 'unpaid' } } })
    expect(h.db.tipPaid).not.toHaveBeenCalled()
  })

  it('handles expiry, refunds, account changes and disconnection', async () => {
    const h = hook(), ev = (type: string, object: unknown) => h.send({ type, account: 'acct_1', livemode: false, data: { object } })
    await ev('checkout.session.expired', { id: 'cs_1' })
    await ev('charge.refunded', { payment_intent: 'pi_1', amount_refunded: 500 })
    await ev('account.updated', { charges_enabled: false, details_submitted: true })
    await ev('account.application.deauthorized', {})
    expect(h.db.tipExpired).toHaveBeenCalledWith('cs_1', 'acct_1')
    expect(h.db.tipRefunded).toHaveBeenCalledWith('pi_1', 'acct_1', 500)
    expect(h.db.syncAccount).toHaveBeenCalledWith('acct_1', false, true)
    expect(h.db.accountRemoved).toHaveBeenCalledWith('acct_1')
  })

  it('closes the order\'s other payment page at Stripe, and retries if that fails', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const h = hook(); h.db.tipPaid.mockResolvedValue([{ session: 'cs_2', account: 'acct_old' }])
    const fee = { latest_charge: { balance_transaction: { fee: 39, net: 461 } } }
    expect((await h.send(paid)).status).toBe(200)
    expect(h.stripe).toHaveBeenLastCalledWith('POST', '/checkout/sessions/cs_2/expire', {}, { account: 'acct_old' })
    for (const status of [400, 403, 404]) {
      h.stripe.mockResolvedValueOnce(fee).mockRejectedValueOnce(new StripeError(status, null, 'nothing to close'))
      expect((await h.send(paid)).status).toBe(200)
    }
    h.stripe.mockResolvedValueOnce(fee).mockRejectedValueOnce(new StripeError(503, null, 'down'))
    expect((await h.send(paid)).status).toBe(500)
    quiet.mockRestore()
  })

  it('answers 500 when saving fails, so Stripe sends it again', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const h = hook(); h.db.tipPaid.mockRejectedValueOnce(new Error('db down'))
    expect((await h.send(paid)).status).toBe(500)
    quiet.mockRestore()
  })
})
