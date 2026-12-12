import { describe, it, expect, vi } from 'vitest'
import { createHandler, DEFAULT_ALLOWED_ORIGINS, DELETION_ALERTS_PER_DAY, MESSAGE_RATE_LIMIT_PER_HOUR, PENDING_CLAIM_TIMEOUT_MS, type Db, type Order, type Profile, type Message, type Dispute, type PrefKey } from '../supabase/functions/send-notification/handler.ts'

// ─── Fixtures ────────────────────────────────────────────────────────────────
const BUYER = '11111111-1111-4111-8111-111111111111'
const SELLER = '22222222-2222-4222-8222-222222222222'
const STRANGER = '33333333-3333-4333-8333-333333333333'
const ORDER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const MESSAGE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const DISPUTE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const SITE = 'https://home-bake.pages.dev'

type World = {
  orders: Record<string, Order>
  profiles: Record<string, Profile>
  prefs: Record<string, Partial<Record<PrefKey, boolean>>>
  messages: Record<string, Message>
  disputes: Dispute[]
  deletionRequests: Record<string, string>
  cancellations: { user_id: string; requested_at: string; cancelled_at: string }[]
  log: { user_id: string; recipient_id?: string; type: string; dedupe_key: string; status: 'pending' | 'sent'; at: string }[]
}

function world(): World {
  return {
    orders: { [ORDER]: { id: ORDER, buyer_id: BUYER, seller_id: SELLER, method: 'pickup', status: 'confirmed', total: 12, items: [{ item_name: 'Lamington', quantity: 2 }, { item_name: 'Scone', quantity: 1 }] } },
    profiles: {
      [BUYER]: { email: 'buyer@example.com', first_name: 'Bea', name: 'Bea B' },
      [SELLER]: { email: 'ann@example.com', first_name: 'Ann', name: "Ann's Kitchen" },
      [STRANGER]: { email: 'x@example.com', first_name: 'X', name: 'X' },
    },
    prefs: {},
    messages: { [MESSAGE]: { id: MESSAGE, order_id: ORDER, sender_id: BUYER, receiver_id: SELLER, body: 'When can I pick up?' } },
    disputes: [{ id: DISPUTE, order_id: ORDER, buyer_id: BUYER, seller_id: SELLER, reason: 'damaged', description: 'Squashed' }],
    deletionRequests: {},
    cancellations: [],
    log: [],
  }
}

function fakeDb(w: World): Db {
  return {
    getOrder: async id => w.orders[id] ?? null,
    getProfile: async id => w.profiles[id] ?? null,
    getPref: async (id, key) => (w.prefs[id] ? w.prefs[id][key] !== false : null),
    getMessage: async id => w.messages[id] ?? null,
    getLatestDispute: async (orderId, buyerId) => w.disputes.filter(d => d.order_id === orderId && d.buyer_id === buyerId).at(-1) ?? null,
    getDeletionRequest: async id => w.deletionRequests[id] ?? null,
    getLatestDeletionCancellation: async id => w.cancellations.filter(c => c.user_id === id).at(-1) ?? null,
    countRecentEmailsOfType: async (type, userId, since) => w.log.filter(l => l.type === type && l.user_id === userId && l.at >= since).length,
    countRecentMessageEmails: async (senderId, recipientId, since) =>
      w.log.filter(l => l.type === 'new_message' && l.user_id === senderId && l.recipient_id === recipientId && l.at >= since).length,
    claimEmail: async (entry, staleBefore) => {
      w.log = w.log.filter(l => !(l.dedupe_key === entry.dedupe_key && l.status === 'pending' && l.at < staleBefore))
      if (w.log.some(l => l.dedupe_key === entry.dedupe_key)) return false
      w.log.push({ ...entry, status: 'pending', at: new Date().toISOString() })
      return true
    },
    markEmailSent: async key => { for (const l of w.log) if (l.dedupe_key === key) l.status = 'sent' },
    releaseEmail: async key => { w.log = w.log.filter(l => !(l.dedupe_key === key && l.status === 'pending')) },
    adminCancelledOrder: async id => !!(w as World & { adminCancelled?: string[] }).adminCancelled?.includes(id),
  }
}

const resendReply = (body: unknown = { id: 'em_1' }, status = 200) =>
  vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }))

// Tokens are just user ids in these tests.
function setup({ w = world(), fetchImpl = resendReply(), ownerAlertEmail = 'owner@example.com' } = {}) {
  const handler = createHandler({ apiKey: 'test-key', db: fakeDb(w), getUserId: async t => (w.profiles[t] ? t : null), fetchImpl, from: 'HomeBaked <n@example.com>', ownerAlertEmail, appUrl: SITE })
  const call = (as: string | null, body: unknown, init: RequestInit = {}) => handler(new Request('https://fn.local/send-notification', {
    method: 'POST',
    headers: { Origin: SITE, ...(as ? { Authorization: `Bearer ${as}` } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    ...init,
  }))
  const sent = () => fetchImpl.mock.calls.map(([, init]) => JSON.parse(init?.body as string))
  return { w, fetchImpl, handler, call, sent }
}

// ─── Who can send (item 1) ───────────────────────────────────────────────────
describe('send-notification: access', () => {
  it('rejects a request with no sign-in (401) and sends nothing', async () => {
    const t = setup()
    const res = await t.call(null, { type: 'new_order', order_id: ORDER })
    expect(res.status).toBe(401)
    expect(t.fetchImpl).not.toHaveBeenCalled()
  })

  it('ignores to/subject/html from the browser: the address comes from the database', async () => {
    const t = setup()
    await t.call(BUYER, { type: 'new_order', order_id: ORDER, to: 'victim@example.com', subject: 'Phish', html: '<a>claim</a>' })
    expect(t.sent().map(e => e.to)).toEqual(['ann@example.com', 'buyer@example.com'])
    expect(t.sent().every(e => e.subject !== 'Phish')).toBe(true)
  })

  it.each([
    ['new_order by someone other than the buyer', SELLER, { type: 'new_order', order_id: ORDER }],
    ['new_order by a stranger', STRANGER, { type: 'new_order', order_id: ORDER }],
    ['order_status by the buyer', BUYER, { type: 'order_status', order_id: ORDER }],
    ['new_message by someone who did not send it', SELLER, { type: 'new_message', message_id: MESSAGE }],
    ['dispute by the seller', SELLER, { type: 'dispute', order_id: ORDER }],
  ])('refuses %s (403)', async (_name, as, body) => {
    const t = setup()
    expect((await t.call(as, body)).status).toBe(403)
    expect(t.fetchImpl).not.toHaveBeenCalled()
  })

  it('refuses a message whose receiver is not on the order', async () => {
    const t = setup()
    t.w.messages[MESSAGE].receiver_id = STRANGER
    expect((await t.call(BUYER, { type: 'new_message', message_id: MESSAGE })).status).toBe(403)
  })

  // Order timing: both new-order emails carry the stored date and window; notes stay in the app.
  it('new_order emails show the pickup date and point to the note without its text', async () => {
    const w = world()
    Object.assign(w.orders[ORDER], { fulfil_date: '2026-12-18', fulfil_window: 'afternoon', has_notes: true })
    const t = setup({ w })
    expect((await t.call(BUYER, { type: 'new_order', order_id: ORDER })).status).toBe(200)
    const [toSeller, toBuyer] = t.sent()
    expect(toSeller.html).toContain('Pickup Fri 18 Dec, Afternoon (12–5)')
    expect(toSeller.html).toContain('The buyer left a note. Open the app to read it.')
    expect(toBuyer.html).toContain('Pickup Fri 18 Dec, Afternoon (12–5)')
  })

  it('does not email the same event twice', async () => {
    const t = setup()
    await t.call(BUYER, { type: 'new_order', order_id: ORDER })
    const again = await t.call(BUYER, { type: 'new_order', order_id: ORDER })
    expect(again.status).toBe(200)
    expect(await again.json()).toMatchObject({ duplicate: true })
    expect(t.fetchImpl).toHaveBeenCalledTimes(2) // seller + buyer, once
  })

  // Item 18: only message emails are rate-limited, per sender and recipient.
  it(`rate-limits message emails to ${MESSAGE_RATE_LIMIT_PER_HOUR} an hour to the same person (429)`, async () => {
    const t = setup()
    for (let i = 0; i < MESSAGE_RATE_LIMIT_PER_HOUR; i++) t.w.log.push({ user_id: BUYER, recipient_id: SELLER, type: 'new_message', dedupe_key: `k${i}`, status: 'sent', at: new Date().toISOString() })
    expect((await t.call(BUYER, { type: 'new_message', message_id: MESSAGE })).status).toBe(429)
    expect(t.fetchImpl).not.toHaveBeenCalled()
  })

  it('the message limit does not block order emails, or messages to someone else', async () => {
    const t = setup()
    for (let i = 0; i < MESSAGE_RATE_LIMIT_PER_HOUR; i++) t.w.log.push({ user_id: BUYER, recipient_id: STRANGER, type: 'new_message', dedupe_key: `k${i}`, status: 'sent', at: new Date().toISOString() })
    expect((await t.call(BUYER, { type: 'new_order', order_id: ORDER })).status).toBe(200)
    expect((await t.call(BUYER, { type: 'new_message', message_id: MESSAGE })).status).toBe(200)
  })

  it('message emails older than an hour do not count towards the limit', async () => {
    const t = setup()
    const old = new Date(Date.now() - 61 * 60 * 1000).toISOString()
    for (let i = 0; i < MESSAGE_RATE_LIMIT_PER_HOUR; i++) t.w.log.push({ user_id: BUYER, recipient_id: SELLER, type: 'new_message', dedupe_key: `k${i}`, status: 'sent', at: old })
    expect((await t.call(BUYER, { type: 'new_message', message_id: MESSAGE })).status).toBe(200)
  })
})

// ─── Who gets what (items 1 and 5) ───────────────────────────────────────────
describe('send-notification: events', () => {
  it('new_order emails the seller and sends the buyer a confirmation', async () => {
    const t = setup()
    const res = await t.call(BUYER, { type: 'new_order', order_id: ORDER })
    expect(res.status).toBe(200)
    expect(t.sent().map(e => [e.to, e.subject])).toEqual([
      ['ann@example.com', '🛒 New order on HomeBaked!'],
      ['buyer@example.com', '🧾 Order received — HomeBaked'],
    ])
    expect(t.sent()[0].html).toContain('2× Lamington, 1× Scone')
    expect(t.sent()[1].html).toContain("Ann&#39;s Kitchen")
  })

  it('sends with the API key and FROM address', async () => {
    const t = setup()
    await t.call(BUYER, { type: 'new_order', order_id: ORDER })
    const [url, init] = t.fetchImpl.mock.calls[0]
    expect(url).toBe('https://api.resend.com/emails')
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer test-key')
    expect(t.sent()[0].from).toBe('HomeBaked <n@example.com>')
  })

  it('order_status emails the buyer about the status stored on the order', async () => {
    const t = setup()
    t.w.orders[ORDER].status = 'ready'
    await t.call(SELLER, { type: 'order_status', order_id: ORDER })
    expect(t.sent().map(e => [e.to, e.subject])).toEqual([['buyer@example.com', '📦 Ready for pickup — HomeBaked']])
  })

  it('order_status sends nothing for a status with no email', async () => {
    const t = setup()
    t.w.orders[ORDER].status = 'disputed'
    expect((await t.call(SELLER, { type: 'order_status', order_id: ORDER })).status).toBe(200)
    expect(t.fetchImpl).not.toHaveBeenCalled()
  })

  // Item 21: Mark Resolved completes a disputed order and Offer Refund cancels it; the
  // app then sends order_status, and the buyer gets the matching email.
  it.each([
    ['completed', '🍰 Order complete — HomeBaked'],
    ['cancelled', 'Order cancelled — HomeBaked'],
  ])('a resolved dispute (order now %s) emails the buyer', async (status, subject) => {
    const t = setup()
    t.w.orders[ORDER].status = status
    expect((await t.call(SELLER, { type: 'order_status', order_id: ORDER })).status).toBe(200)
    expect(t.sent().map(e => [e.to, e.subject])).toEqual([['buyer@example.com', subject]])
  })

  it('new_message emails the receiver with the stored message text', async () => {
    const t = setup()
    await t.call(BUYER, { type: 'new_message', message_id: MESSAGE })
    expect(t.sent().map(e => e.to)).toEqual(['ann@example.com'])
    expect(t.sent()[0].html).toContain('When can I pick up?')
  })

  it('dispute emails the seller', async () => {
    const t = setup()
    await t.call(BUYER, { type: 'dispute', order_id: ORDER })
    expect(t.sent().map(e => [e.to, e.subject])).toEqual([['ann@example.com', '⚠️ A buyer has reported an issue — HomeBaked']])
    expect(t.sent()[0].html).toContain('item arrived damaged')
  })

  // Was: it.todo('KNOWN BUG: honour other users' opt-outs ...') in tests/email.test.js.
  it.each([
    ['new_order', BUYER, { type: 'new_order', order_id: ORDER }, SELLER, 'email_new_order'],
    ['order_status', SELLER, { type: 'order_status', order_id: ORDER }, BUYER, 'email_order_update'],
    ['new_message', BUYER, { type: 'new_message', message_id: MESSAGE }, SELLER, 'email_new_message'],
    ['dispute', BUYER, { type: 'dispute', order_id: ORDER }, SELLER, 'email_dispute'],
  ] as const)('%s honours the other party\'s opt-out', async (_name, as, body, recipient, pref) => {
    const t = setup()
    t.w.prefs[recipient] = { [pref]: false }
    await t.call(as, body)
    expect(t.sent().map(e => e.to)).not.toContain(t.w.profiles[recipient].email)
  })

  it('sends when the recipient has no prefs row', async () => {
    const t = setup()
    await t.call(BUYER, { type: 'new_message', message_id: MESSAGE })
    expect(t.sent()).toHaveLength(1)
  })

  it('skips a recipient with no email on file', async () => {
    const t = setup()
    t.w.profiles[SELLER].email = null
    await t.call(BUYER, { type: 'new_order', order_id: ORDER })
    expect(t.sent().map(e => e.to)).toEqual(['buyer@example.com'])
  })

  it('returns 404 for an order that does not exist', async () => {
    const t = setup()
    expect((await t.call(BUYER, { type: 'new_order', order_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' })).status).toBe(404)
  })
})

// ─── Edge function basics (item 6) ───────────────────────────────────────────
describe('send-notification: HTTP basics', () => {
  // Was KNOWN BUG: answers the CORS preflight
  it('answers the CORS preflight for our site', async () => {
    const t = setup()
    const res = await t.handler(new Request('https://fn.local/x', { method: 'OPTIONS', headers: { Origin: 'https://dev.home-bake.pages.dev' } }))
    expect(res.ok).toBe(true)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://dev.home-bake.pages.dev')
    expect(res.headers.get('Access-Control-Allow-Headers')).toContain('authorization')
  })

  it('does not echo an unknown origin', async () => {
    const t = setup()
    const res = await t.handler(new Request('https://fn.local/x', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } }))
    expect(res.headers.get('Access-Control-Allow-Origin')).not.toBe('https://evil.example')
  })

  // Was KNOWN BUG: sets CORS headers on the POST response
  it('sets CORS headers on every response, including errors', async () => {
    const t = setup()
    expect((await t.call(BUYER, { type: 'new_order', order_id: ORDER })).headers.get('Access-Control-Allow-Origin')).toBe(SITE)
    expect((await t.call(null, { type: 'new_order', order_id: ORDER })).headers.get('Access-Control-Allow-Origin')).toBe(SITE)
  })

  // Was KNOWN BUG: passes through Resend's error status
  it('passes through Resend\'s error status', async () => {
    const t = setup({ fetchImpl: resendReply({ message: 'domain not verified' }, 403) })
    expect((await t.call(BUYER, { type: 'new_message', message_id: MESSAGE })).status).toBe(403)
  })

  // Was KNOWN BUG: returns a 4xx (not a crash) for a malformed body
  it('returns 400 for a malformed body', async () => {
    const t = setup()
    expect((await t.call(BUYER, 'not json')).status).toBe(400)
  })

  it.each([
    ['an unknown type', { type: 'spam', order_id: ORDER }],
    ['a missing id', { type: 'new_order' }],
    ['an id that is not a uuid', { type: 'new_order', order_id: '1 or 1=1' }],
    ['a prototype key as type', { type: 'constructor', order_id: ORDER }],
  ])('returns 400 for %s', async (_name, body) => {
    const t = setup()
    expect((await t.call(BUYER, body)).status).toBe(400)
  })

  it('returns 500 (with CORS) when the database fails', async () => {
    const w = world()
    const db = { ...fakeDb(w), getOrder: async () => { throw new Error('db down') } }
    const handler = createHandler({ apiKey: 'k', db, getUserId: async t => t, fetchImpl: resendReply() })
    const res = await handler(new Request('https://fn.local/x', { method: 'POST', headers: { Authorization: `Bearer ${BUYER}` }, body: JSON.stringify({ type: 'new_order', order_id: ORDER }) }))
    expect(res.status).toBe(500)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeTruthy()
  })
})

// ─── Step 1 follow-ups (QA, after doc items 1, 5, 6, 7, 11, 12 landed) ─────────
describe('send-notification: follow-ups', () => {
  const orderFor = (i: number, status: string): Order => ({
    id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, '0')}`, buyer_id: BUYER, seller_id: SELLER,
    method: 'pickup', status, total: 5, items: [{ item_name: 'Scone', quantity: 1 }],
  })

  // The dedupe key is written to email_log BEFORE Resend is called. If Resend fails
  // (outage, rate limit, bad domain) the event is marked done and can never be retried,
  // so the seller never hears about the order.
  // Was KNOWN BUG (item 17)
  it('an event whose email failed can be retried', async () => {
    const t = setup({ fetchImpl: resendReply({ message: 'internal' }, 500) })
    const first = await t.call(BUYER, { type: 'new_order', order_id: ORDER })
    expect(first.status).toBe(500)

    t.fetchImpl.mockImplementation(async () => new Response(JSON.stringify({ id: 'em_2' }), { status: 200 }))
    const retry = await t.call(BUYER, { type: 'new_order', order_id: ORDER })
    expect(await retry.json()).not.toMatchObject({ duplicate: true })
    expect(t.sent().map(m => m.to)).toContain('ann@example.com')
  })

  // The 30/hour limit is per caller and counts every event type. A seller confirming,
  // readying and completing 11 orders in an hour makes 33 status events, so the last
  // buyers silently get no email (the app ignores the 429). Same for a busy chat.
  // Was KNOWN BUG (item 18)
  it('a busy seller (11 orders x 3 status changes in an hour) still notifies every buyer', async () => {
    const w = world()
    const t = setup({ w })
    const statuses: number[] = []
    for (let i = 1; i <= 11; i++) {
      for (const s of ['confirmed', 'ready', 'completed']) {
        const o = orderFor(i, s)
        w.orders[o.id] = o
        statuses.push((await t.call(SELLER, { type: 'order_status', order_id: o.id })).status)
      }
    }
    expect(statuses.filter(s => s === 429)).toEqual([])
  })

  it('a retry resends only the email that failed, not the one that went out', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const to = JSON.parse(init?.body as string).to
      return to === 'buyer@example.com'
        ? new Response(JSON.stringify({ message: 'internal' }), { status: 500 })
        : new Response(JSON.stringify({ id: 'em_1' }), { status: 200 })
    })
    const t = setup({ fetchImpl })
    expect((await t.call(BUYER, { type: 'new_order', order_id: ORDER })).status).toBe(500)
    fetchImpl.mockImplementation(async () => new Response(JSON.stringify({ id: 'em_2' }), { status: 200 }))
    expect((await t.call(BUYER, { type: 'new_order', order_id: ORDER })).status).toBe(200)
    expect(t.sent().map(m => m.to)).toEqual(['ann@example.com', 'buyer@example.com', 'buyer@example.com'])
    expect(t.w.log.map(l => [l.dedupe_key, l.status])).toEqual([[`new_order:${ORDER}:seller`, 'sent'], [`new_order:${ORDER}:buyer`, 'sent']])
  })

  it('a network error releases the claim so the email can be retried', async () => {
    const t = setup({ fetchImpl: vi.fn(async () => { throw new Error('network down') }) as any })
    expect((await t.call(SELLER, { type: 'order_status', order_id: ORDER })).status).toBe(500)
    expect(t.w.log).toEqual([])
  })

  it('an email another request is sending right now is not sent twice', async () => {
    const t = setup()
    t.w.log.push({ user_id: SELLER, recipient_id: BUYER, type: 'order_status', dedupe_key: `order_status:${ORDER}:confirmed`, status: 'pending', at: new Date().toISOString() })
    expect(await (await t.call(SELLER, { type: 'order_status', order_id: ORDER })).json()).toMatchObject({ duplicate: true })
    expect(t.fetchImpl).not.toHaveBeenCalled()
  })

  it('a claim left pending by a crashed request is retried after the timeout', async () => {
    const t = setup()
    const stale = new Date(Date.now() - PENDING_CLAIM_TIMEOUT_MS - 1000).toISOString()
    t.w.log.push({ user_id: SELLER, recipient_id: BUYER, type: 'order_status', dedupe_key: `order_status:${ORDER}:confirmed`, status: 'pending', at: stale })
    expect((await t.call(SELLER, { type: 'order_status', order_id: ORDER })).status).toBe(200)
    expect(t.sent().map(m => m.to)).toEqual(['buyer@example.com'])
  })

  // Good news for doc item 10: the email reflects the status stored in the database, so
  // if the seller's update failed and the order is still pending, no email goes out.
  it('order_status sends nothing if the order is still pending (the update never landed)', async () => {
    const w = world()
    w.orders[ORDER].status = 'pending'
    const t = setup({ w })
    const res = await t.call(SELLER, { type: 'order_status', order_id: ORDER })
    expect(res.status).toBe(200)
    expect(t.fetchImpl).not.toHaveBeenCalled()
  })

  it('a stranger cannot trigger any event on someone else\'s order', async () => {
    const t = setup()
    for (const body of [
      { type: 'new_order', order_id: ORDER },
      { type: 'order_status', order_id: ORDER },
      { type: 'dispute', order_id: ORDER },
      { type: 'new_message', message_id: MESSAGE },
    ]) {
      expect((await t.call(STRANGER, body)).status).toBe(403)
    }
    expect(t.fetchImpl).not.toHaveBeenCalled()
  })

  it('the buyer cannot send the seller-only status email, and the seller cannot send new_order', async () => {
    const t = setup()
    expect((await t.call(BUYER, { type: 'order_status', order_id: ORDER })).status).toBe(403)
    expect((await t.call(SELLER, { type: 'new_order', order_id: ORDER })).status).toBe(403)
  })

  it('a second dispute on the same order emails the seller again', async () => {
    const w = world()
    const t = setup({ w })
    await t.call(BUYER, { type: 'dispute', order_id: ORDER })
    w.disputes.push({ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', order_id: ORDER, buyer_id: BUYER, seller_id: SELLER, reason: 'other', description: 'Again' })
    await t.call(BUYER, { type: 'dispute', order_id: ORDER })
    expect(t.sent().filter(m => m.to === 'ann@example.com')).toHaveLength(2)
  })

  it('the receiver of a message cannot re-notify it as if they sent it', async () => {
    const t = setup()
    expect((await t.call(SELLER, { type: 'new_message', message_id: MESSAGE })).status).toBe(403)
  })

  // Item names in the seller's email come from order_items.item_name, which the BUYER's
  // browser writes (doc items 4 and 9). Escaping stops HTML, but a buyer can still put
  // arbitrary text in a seller's inbox under our name. Fixed when place_order copies names
  // from menu_items.
  // Was KNOWN BUG (item 14)
  it('new_order sends the buyer "Order received", not "Order confirmed"', async () => {
    const t = setup()
    await t.call(BUYER, { type: 'new_order', order_id: ORDER })
    expect(t.sent().find(e => e.to === 'buyer@example.com')?.subject).toBe('🧾 Order received — HomeBaked')
  })

  // Item 9: place_order names and prices every line from menu_items, so new-order emails
  // show the menu name. Checked in the database by supabase/tests/items_8_9_place_order.sql.
})

// ─── Hotfix: no built-in sender, no localhost in the default origins ─────────────
describe('send-notification: configuration (hotfix)', () => {
  const noSender = (w = world(), fetchImpl = resendReply()) => {
    const handler = createHandler({ apiKey: 'k', db: fakeDb(w), getUserId: async t => (w.profiles[t] ? t : null), fetchImpl, appUrl: SITE })
    const call = (as: string, body: unknown) => handler(new Request('https://fn.local/x', { method: 'POST', headers: { Origin: SITE, Authorization: `Bearer ${as}` }, body: JSON.stringify(body) }))
    return { w, fetchImpl, call }
  }

  it('with no EMAIL_FROM, logs an error and sends nothing', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const t = noSender()
    const res = await t.call(BUYER, { type: 'new_order', order_id: ORDER })
    expect(res.status).toBe(503)
    expect(t.fetchImpl).not.toHaveBeenCalled()
    expect(err).toHaveBeenCalledWith(expect.stringMatching(/EMAIL_FROM is not set/), expect.anything())
  })

  it('with no EMAIL_FROM, claims nothing, so the email can go out once it is set', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const t = noSender()
    await t.call(BUYER, { type: 'new_order', order_id: ORDER })
    expect(t.w.log).toEqual([])
    const later = setup({ w: t.w })
    expect((await later.call(BUYER, { type: 'new_order', order_id: ORDER })).status).toBe(200)
    expect(later.sent()).toHaveLength(2)
  })

  it.each([[''], ['   ']])('an empty or blank EMAIL_FROM (%j) counts as missing', async (blank) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const w = world(); const fetchImpl = resendReply()
    const handler = createHandler({ apiKey: 'k', db: fakeDb(w), getUserId: async t => t, fetchImpl, from: blank })
    const res = await handler(new Request('https://fn.local/x', { method: 'POST', headers: { Authorization: `Bearer ${BUYER}` }, body: JSON.stringify({ type: 'new_order', order_id: ORDER }) }))
    expect(res.status).toBe(503)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('the default CORS origins are the production and dev sites only (D-3)', async () => {
    expect(DEFAULT_ALLOWED_ORIGINS).toEqual(['https://home-bake.pages.dev', 'https://dev.home-bake.pages.dev'])
    const t = setup()
    const res = await t.handler(new Request('https://fn.local/x', { method: 'OPTIONS', headers: { Origin: 'http://localhost:5173' } }))
    expect(res.headers.get('Access-Control-Allow-Origin')).not.toBe('http://localhost:5173')
  })

  it('localhost is still allowed when ALLOWED_ORIGINS lists it', async () => {
    const w = world()
    const handler = createHandler({ apiKey: 'k', db: fakeDb(w), getUserId: async t => t, from: 'x <x@example.com>',
      allowedOrigins: [...DEFAULT_ALLOWED_ORIGINS, 'http://localhost:5173'] })
    const res = await handler(new Request('https://fn.local/x', { method: 'OPTIONS', headers: { Origin: 'http://localhost:5173' } }))
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173')
  })
})

// ─── Batch 28-37, item 3(c): owner alert for a deletion request ─────────────
describe('send-notification: account deletion alert', () => {
  const REQUESTED = '2026-12-04T06:00:00.000Z'

  it("emails the owner address (not the user) with the user's details and the 30-day date", async () => {
    const t = setup()
    t.w.deletionRequests[BUYER] = REQUESTED
    const res = await t.call(BUYER, { type: 'account_deletion' })
    expect(res.status).toBe(200)
    expect(t.sent()).toHaveLength(1)
    const [mail] = t.sent()
    expect(mail.to).toBe('owner@example.com')
    expect(mail.html).toContain('buyer@example.com')
    expect(mail.html).toContain(BUYER)
    expect(mail.html).toContain('3 January 2027')
  })

  it('ignores a "to" from the browser', async () => {
    const t = setup()
    t.w.deletionRequests[BUYER] = REQUESTED
    await t.call(BUYER, { type: 'account_deletion', to: 'victim@example.com', user_id: SELLER })
    expect(t.sent().map(e => e.to)).toEqual(['owner@example.com'])
    expect(t.sent()[0].html).not.toContain('ann@example.com')
  })

  it('refuses when the caller has no pending request (404) and sends nothing', async () => {
    const t = setup()
    expect((await t.call(BUYER, { type: 'account_deletion' })).status).toBe(404)
    expect(t.fetchImpl).not.toHaveBeenCalled()
  })

  it('alerts once per request, and again after cancel and a new request', async () => {
    const t = setup()
    t.w.deletionRequests[BUYER] = REQUESTED
    await t.call(BUYER, { type: 'account_deletion' })
    expect(await (await t.call(BUYER, { type: 'account_deletion' })).json()).toMatchObject({ duplicate: true })
    t.w.deletionRequests[BUYER] = '2026-12-04T07:00:00.000Z'
    expect((await t.call(BUYER, { type: 'account_deletion' })).status).toBe(200)
    expect(t.fetchImpl).toHaveBeenCalledTimes(2)
  })

  it(`stops after ${DELETION_ALERTS_PER_DAY} alerts a day for one user (429)`, async () => {
    const t = setup()
    for (let i = 0; i < DELETION_ALERTS_PER_DAY; i++) t.w.log.push({ user_id: BUYER, recipient_id: BUYER, type: 'account_deletion', dedupe_key: `d${i}`, status: 'sent', at: new Date().toISOString() })
    t.w.deletionRequests[BUYER] = REQUESTED
    expect((await t.call(BUYER, { type: 'account_deletion' })).status).toBe(429)
    expect(t.fetchImpl).not.toHaveBeenCalled()
  })

  it('sends nothing without OWNER_ALERT_EMAIL (503)', async () => {
    const t = setup({ ownerAlertEmail: '  ' })
    t.w.deletionRequests[BUYER] = REQUESTED
    expect((await t.call(BUYER, { type: 'account_deletion' })).status).toBe(503)
    expect(t.fetchImpl).not.toHaveBeenCalled()
  })

  it('escapes the name in the owner email', async () => {
    const t = setup()
    t.w.profiles[BUYER].name = '<img src=x onerror=alert(1)>'
    t.w.deletionRequests[BUYER] = REQUESTED
    await t.call(BUYER, { type: 'account_deletion' })
    expect(t.sent()[0].html).not.toContain('<img')
  })
})

describe('send-notification: deletion cancelled alert', () => {
  const C = { user_id: BUYER, requested_at: '2026-12-04T06:00:00.000Z', cancelled_at: '2026-12-05T01:00:00.000Z' }

  it('tells the owner not to delete, with the user and dates', async () => {
    const t = setup()
    t.w.cancellations.push(C)
    expect((await t.call(BUYER, { type: 'account_deletion_cancelled' })).status).toBe(200)
    const [mail] = t.sent()
    expect(mail.to).toBe('owner@example.com')
    expect(mail.subject).toMatch(/cancelled/i)
    expect(mail.html).toContain('Do not delete this account')
    expect(mail.html).toContain('buyer@example.com')
    expect(mail.html).toContain('4 December 2026')
  })

  it('refuses while the request is still pending (409), and with no cancellation (404)', async () => {
    const t = setup()
    t.w.deletionRequests[BUYER] = C.requested_at
    t.w.cancellations.push(C)
    expect((await t.call(BUYER, { type: 'account_deletion_cancelled' })).status).toBe(409)
    expect((await t.call(SELLER, { type: 'account_deletion_cancelled' })).status).toBe(404)
    expect(t.fetchImpl).not.toHaveBeenCalled()
  })

  it('alerts once per cancelled request, at most a few a day, and not without OWNER_ALERT_EMAIL', async () => {
    const t = setup()
    t.w.cancellations.push(C)
    await t.call(BUYER, { type: 'account_deletion_cancelled' })
    expect(await (await t.call(BUYER, { type: 'account_deletion_cancelled' })).json()).toMatchObject({ duplicate: true })
    for (let i = 0; i < DELETION_ALERTS_PER_DAY; i++) t.w.log.push({ user_id: BUYER, recipient_id: BUYER, type: 'account_deletion_cancelled', dedupe_key: `c${i}`, status: 'sent', at: new Date().toISOString() })
    t.w.cancellations.push({ ...C, requested_at: '2026-12-05T02:00:00.000Z' })
    expect((await t.call(BUYER, { type: 'account_deletion_cancelled' })).status).toBe(429)
    expect(t.fetchImpl).toHaveBeenCalledTimes(1)
    const off = setup({ ownerAlertEmail: '' })
    off.w.cancellations.push(C)
    expect((await off.call(BUYER, { type: 'account_deletion_cancelled' })).status).toBe(503)
  })
})

// ─── Admin cancel (owner's decision A) ───────────────────────────────────────
describe('send-notification: admin_order_cancelled', () => {
  const ADMIN = '44444444-4444-4444-8444-444444444444'
  function adminSetup({ admin = true } = {}) {
    const w = world() as ReturnType<typeof world> & { adminCancelled?: string[] }
    w.profiles[ADMIN] = { email: 'admin@example.com', first_name: 'Ada', name: 'Ada Admin' }
    w.orders[ORDER].status = 'cancelled'
    w.adminCancelled = [ORDER]
    const fetchImpl = resendReply()
    const handler = createHandler({ apiKey: 'k', db: fakeDb(w), getUserId: async t => (w.profiles[t] ? t : null), isAdmin: async t => admin && t === ADMIN, fetchImpl, from: 'HomeBaked <n@example.com>', appUrl: SITE })
    const call = (as: string) => handler(new Request('https://fn.local/send-notification', { method: 'POST', headers: { Authorization: `Bearer ${as}` }, body: JSON.stringify({ type: 'admin_order_cancelled', order_id: ORDER }) }))
    const sent = () => fetchImpl.mock.calls.map(([, init]) => JSON.parse(init?.body as string))
    return { w, call, sent, fetchImpl }
  }

  it('emails both the buyer and the seller, once each', async () => {
    const t = adminSetup()
    expect((await t.call(ADMIN)).status).toBe(200)
    expect(t.sent().map(m => m.to).sort()).toEqual(['ann@example.com', 'buyer@example.com'])
    expect(t.sent().every(m => m.subject === 'Order cancelled — HomeBaked')).toBe(true)
    expect(t.sent().find(m => m.to === 'buyer@example.com').html).toMatch(/HomeBaked team has cancelled order #aaaaaaaa from <strong>Ann&#39;s Kitchen<\/strong>/)
    await t.call(ADMIN)
    expect(t.fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('refuses anyone who is not an admin, even a party to the order', async () => {
    const t = adminSetup({ admin: false })
    expect((await t.call(ADMIN)).status).toBe(403)
    expect((await t.call(BUYER)).status).toBe(403)
    expect(t.fetchImpl).not.toHaveBeenCalled()
  })

  it('refuses an order that an admin did not cancel', async () => {
    const t = adminSetup()
    t.w.adminCancelled = []
    expect((await t.call(ADMIN)).status).toBe(409)
    t.w.adminCancelled = [ORDER]
    t.w.orders[ORDER].status = 'confirmed'
    expect((await t.call(ADMIN)).status).toBe(409)
    expect(t.fetchImpl).not.toHaveBeenCalled()
  })
})
