import { describe, it, expect, vi } from 'vitest'
import {
  DELIVERY_FEE, groupCartBySeller, sellerOrderTotal, cartSummary, createOrders, sendOrderEmails, checkoutErrorMessage,
  nextStatuses, statusChatMessage, updateOrderStatus, resolveDispute, reportIssue,
} from '../src/lib/orders.js'
import * as orders from '../src/lib/orders.js'
import { fakeSupabase, NO_ROWS } from './fakeSupabase.js'

// ─── Fixtures ────────────────────────────────────────────────────────────────
const ann = { id: 'seller-ann', name: "Ann's Kitchen", delivery: true }
const bob = { id: 'seller-bob', name: "Bob's Bakes", delivery: true }
const lamington = { id: 'm-lam', name: 'Lamington', price: 4.5 }
const scone = { id: 'm-scone', name: 'Scone', price: 3 }
const brownie = { id: 'm-brownie', name: 'Brownie', price: 5 }

const BUYER = 'buyer-1'
const BUYER_EMAIL = 'buyer@example.com'
const emails = { 'seller-ann': 'ann@example.com', 'seller-bob': 'bob@example.com', [BUYER]: BUYER_EMAIL }

// What place_order returns: one { order_id, seller_id, total } per baker, priced from the menu.
const MENU = { 'm-lam': lamington, 'm-scone': scone, 'm-brownie': brownie }
const SELLER_OF = { 'm-lam': 'seller-ann', 'm-scone': 'seller-ann', 'm-brownie': 'seller-bob' }
function placeOrderReply({ items, method }, nextId) {
  const bySeller = {}
  for (const l of items) (bySeller[SELLER_OF[l.menu_item_id]] ??= []).push(l)
  return Object.entries(bySeller).map(([seller_id, lines]) => ({
    order_id: nextId(), seller_id,
    total: lines.reduce((t, l) => t + MENU[l.menu_item_id].price * l.qty, 0) + (method === 'delivery' ? DELIVERY_FEE : 0),
  }))
}

// A happy-path backend: inserts succeed with generated ids, profiles have emails, no prefs rows.
function happyBackend(overrides = () => undefined) {
  let n = 0
  return fakeSupabase(q => {
    const o = overrides(q)
    if (o !== undefined) return o
    if (q.table === 'orders' && q.op === 'insert') return { data: { id: `order-${++n}`, ...q.payload } }
    if (q.table === 'orders' && q.op === 'update') return { data: [{ id: q.filters.id }] }
    if (q.table === 'rpc:place_order') return { data: placeOrderReply(q.payload, () => `order-${++n}`) }
    if (q.table === 'profiles') return { data: { email: emails[q.filters.id] ?? null } }
    if (q.table === 'notification_prefs') return { error: NO_ROWS }
  })
}

// ─── Cart grouping & totals ──────────────────────────────────────────────────
describe('groupCartBySeller', () => {
  it('groups lines by seller, preserving order', () => {
    const g = groupCartBySeller([
      { seller: ann, item: lamington, qty: 2 },
      { seller: bob, item: brownie, qty: 1 },
      { seller: ann, item: scone, qty: 1 },
    ])
    expect(Object.keys(g)).toEqual(['seller-ann', 'seller-bob'])
    expect(g['seller-ann'].items).toEqual([{ item: lamington, qty: 2 }, { item: scone, qty: 1 }])
    expect(g['seller-bob'].seller).toBe(bob)
  })

  it('returns nothing for an empty cart', () => {
    expect(groupCartBySeller([])).toEqual({})
  })
})

describe('sellerOrderTotal', () => {
  const lines = [{ item: lamington, qty: 2 }, { item: scone, qty: 1 }]
  it('is the item subtotal for pickup', () => expect(sellerOrderTotal(lines, 'pickup')).toBe(12))
  it('adds the $8.50 delivery fee for delivery', () => expect(sellerOrderTotal(lines, 'delivery')).toBe(20.5))
})

// ─── Placing an order ────────────────────────────────────────────────────────
describe('cartSummary', () => {
  const cart = [{ seller: ann, item: lamington, qty: 2 }, { seller: bob, item: brownie, qty: 1 }, { seller: ann, item: scone, qty: 1 }]

  it('charges $8.50 delivery per baker and groups lines by baker', () => {
    const s = cartSummary(cart, 'delivery')
    expect(s.bakers.map(b => [b.seller.id, b.subtotal, b.fee, b.total])).toEqual([['seller-ann', 12, 8.5, 20.5], ['seller-bob', 5, 8.5, 13.5]])
    expect([s.subtotal, s.fee, s.total, s.splits]).toEqual([17, 17, 34, true])
  })

  it('has no fee for pickup', () => {
    expect(cartSummary(cart, 'pickup')).toMatchObject({ fee: 0, total: 17 })
  })

  it('does not split a one-baker cart', () => {
    expect(cartSummary([{ seller: ann, item: lamington, qty: 1 }], 'delivery')).toMatchObject({ splits: false, fee: DELIVERY_FEE, total: 13 })
  })
})

describe('createOrders', () => {
  // Item 9: checkout is one place_order call. The database reads names, prices and
  // sellers from menu_items and writes every baker's order in one transaction.
  it('places the whole cart in one place_order call with only item ids and quantities', async () => {
    const sb = happyBackend()
    const cart = [{ seller: ann, item: lamington, qty: 2 }, { seller: ann, item: scone, qty: 1 }]
    const res = await createOrders(sb, { buyerId: BUYER, items: cart, method: 'pickup', addr: '', idempotencyKey: 'key-1' })

    expect(res.ok).toBe(true)
    expect(sb.calls.map(c => c.table)).toEqual(['rpc:place_order'])
    expect(sb.calls[0].payload).toEqual({
      items: [{ menu_item_id: 'm-lam', qty: 2 }, { menu_item_id: 'm-scone', qty: 1 }],
      method: 'pickup', delivery_address: '', idempotency_key: 'key-1',
    })
    expect(res.placed.map(p => [p.orderId, p.total, p.g.seller.id])).toEqual([['order-1', 12, 'seller-ann']])
  })

  it('returns one placed order per seller, each with that seller\'s cart lines', async () => {
    const sb = happyBackend()
    const cart = [{ seller: ann, item: lamington, qty: 1 }, { seller: bob, item: brownie, qty: 2 }]
    const res = await createOrders(sb, { buyerId: BUYER, items: cart, method: 'pickup', addr: '' })

    expect(res.ok).toBe(true)
    expect(res.placed.map(p => [p.g.seller.id, p.total])).toEqual([['seller-ann', 4.5], ['seller-bob', 10]])
    expect(res.placed[1].g.items).toEqual([{ item: brownie, qty: 2 }])
  })

  it('sends the delivery address only for delivery orders', async () => {
    let sb = happyBackend()
    await createOrders(sb, { buyerId: BUYER, items: [{ seller: ann, item: scone, qty: 1 }], method: 'delivery', addr: '1 Hay St, Perth' })
    expect(sb.calls[0].payload).toMatchObject({ method: 'delivery', delivery_address: '1 Hay St, Perth' })
    sb = happyBackend()
    await createOrders(sb, { buyerId: BUYER, items: [{ seller: ann, item: scone, qty: 1 }], method: 'pickup', addr: '1 Hay St, Perth' })
    expect(sb.calls[0].payload).toMatchObject({ method: 'pickup', delivery_address: '' })
  })

  it('never sends a name or price: the database reads them from the menu', async () => {
    const sb = happyBackend()
    await createOrders(sb, { buyerId: BUYER, items: [{ seller: ann, item: { ...scone, name: '<a>evil</a>', price: 0.01 }, qty: 1 }], method: 'pickup', addr: '' })
    expect(JSON.stringify(sb.calls[0].payload)).not.toMatch(/evil|0\.01/)
  })

  it('fails when place_order fails', async () => {
    const sb = happyBackend(q => (q.table === 'rpc:place_order' ? { error: { message: 'an item in your cart is no longer available' } } : undefined))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await createOrders(sb, { buyerId: BUYER, items: [{ seller: ann, item: scone, qty: 1 }], method: 'pickup', addr: '' })
    expect(res.ok).toBe(false)
    expect(spy).toHaveBeenCalled()
  })

  // S-1 / S-2: place_order's own refusals are shown to the buyer as written.
  it('returns a readable message when place_order refuses the checkout', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const [error, message] of [
      [{ code: '22023', message: "You can't order from your own shop." }, "You can't order from your own shop."],
      [{ code: '54000', message: "You've placed a lot of orders in the last hour. Please try again later." }, "You've placed a lot of orders in the last hour. Please try again later."],
      [{ code: '22023', message: 'an item in your cart is no longer available' }, 'An item in your cart is no longer available.'],
      [{ code: '08006', message: 'connection reset' }, "Couldn't place your order — please try again"],
      [{ message: 'FetchError: network down' }, "Couldn't place your order — please try again"],
    ]) {
      const sb = happyBackend(q => (q.table === 'rpc:place_order' ? { error } : undefined))
      const res = await createOrders(sb, { buyerId: BUYER, items: [{ seller: ann, item: scone, qty: 1 }], method: 'pickup', addr: '' })
      expect(res).toMatchObject({ ok: false, message })
    }
  })

  it('checkoutErrorMessage never shows database internals', () => {
    expect(checkoutErrorMessage({ code: '23514', message: 'new row violates check constraint "orders_buyer_not_seller"' })).toBe("Couldn't place your order — please try again")
    expect(checkoutErrorMessage(null)).toBe("Couldn't place your order — please try again")
  })

  // Item 8 (PM decision, 3 Dec): delivery is $8.50 PER BAKER. The Cart uses cartTotals()
  // from src/lib/orders.js:
  //   cartTotals(cart, method) -> { subtotal, sellerCount, fee, total }
  // and its total must equal the sum of the stored order totals.
  // Fixed on dev (item 8); QA closes it.
  it('item 8: checkout charges $8.50 per baker and matches the stored order totals', async () => {
    expect(typeof orders.cartTotals).toBe('function')
    for (const [cart, method, fee] of [
      [[{ seller: ann, item: lamington, qty: 1 }], 'delivery', 8.5],
      [[{ seller: ann, item: lamington, qty: 1 }, { seller: bob, item: brownie, qty: 2 }], 'delivery', 17],
      [[{ seller: ann, item: lamington, qty: 1 }, { seller: bob, item: brownie, qty: 2 }], 'pickup', 0],
    ]) {
      const sb = happyBackend()
      const res = await createOrders(sb, { buyerId: BUYER, items: cart, method, addr: '1 Hay St' })
      const stored = res.placed.reduce((a, p) => a + p.total, 0)
      const shown = orders.cartTotals(cart, method)
      expect(shown.fee).toBeCloseTo(fee)
      expect(shown.sellerCount).toBe(new Set(cart.map(c => c.seller.id)).size)
      expect(shown.total).toBeCloseTo(stored)
    }
  })

  // Was KNOWN BUG (item 9): seller A's order was committed, seller B's insert failed, and
  // a retry created a duplicate order for A. place_order is one transaction now, so a
  // failure reports nothing placed (the database checks are in the migration, and were
  // run against dev).
  it('a failed checkout leaves no orders behind (multi-seller partial failure)', async () => {
    const sb = happyBackend(q => (q.table === 'rpc:place_order' ? { error: { message: 'timeout' } } : undefined))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const cart = [{ seller: ann, item: lamington, qty: 1 }, { seller: bob, item: brownie, qty: 1 }]
    const res = await createOrders(sb, { buyerId: BUYER, items: cart, method: 'pickup', addr: '' })
    expect(res.ok).toBe(false)
    expect(res.placed).toEqual([])
  })

  // Was KNOWN BUG (item 9): the order row was written before its items, so a failed items
  // insert left the seller an empty order. The browser no longer writes orders or
  // order_items at all.
  it('a failed checkout does not leave an empty order row', async () => {
    const sb = happyBackend(q => (q.table === 'rpc:place_order' ? { error: { message: 'rls' } } : undefined))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await createOrders(sb, { buyerId: BUYER, items: [{ seller: ann, item: scone, qty: 1 }], method: 'pickup', addr: '' })
    expect(sb.calls.filter(c => c.table === 'orders' || c.table === 'order_items')).toEqual([])
  })
})

// ─── New-order emails ────────────────────────────────────────────────────────
// Who gets emailed, opt-outs and email content are decided by the edge function now:
// see tests/send-notification.test.ts and tests/email-templates.test.ts.
describe('sendOrderEmails', () => {
  it('sends one new_order event per placed order, and nothing else', async () => {
    const sb = happyBackend()
    await sendOrderEmails(sb, [{ orderId: 'order-1' }, { orderId: 'order-2' }])
    expect(sb.invokes.map(i => i.body)).toEqual([{ type: 'new_order', order_id: 'order-1' }, { type: 'new_order', order_id: 'order-2' }])
    expect(sb.calls).toHaveLength(0) // no profile or prefs lookups from the browser
  })

  it('a failure for one order does not stop the next', async () => {
    let n = 0
    const sb = fakeSupabase(undefined, () => { if (n++ === 0) throw new Error('boom'); return { data: {}, error: null } })
    await expect(sendOrderEmails(sb, [{ orderId: 'order-1' }, { orderId: 'order-2' }])).resolves.toBeUndefined()
    expect(sb.invokes).toHaveLength(2)
  })
})

// ─── Status changes ──────────────────────────────────────────────────────────
describe('nextStatuses', () => {
  it.each([
    ['pending', ['confirmed', 'ready', 'completed', 'cancelled']],
    ['confirmed', ['ready', 'completed', 'cancelled']],
    ['ready', ['completed', 'cancelled']],
    ['completed', ['cancelled']],
  ])('from %s → %j', (from, expected) => {
    expect(nextStatuses(from)).toEqual(expected)
  })

  it('never offers moving backwards', () => {
    expect(nextStatuses('ready')).not.toContain('confirmed')
  })
})

describe('status chat messages', () => {
  it.each([
    ['confirmed', 'pickup', 'Your order has been confirmed! 🎉'],
    ['ready', 'pickup', 'Your order is ready for pickup! 📦'],
    ['ready', 'delivery', 'Your order is out for delivery! 🚗'],
    ['completed', 'pickup', 'Order complete! Thanks for supporting local bakers 🍰'],
    ['cancelled', 'delivery', 'Unfortunately this order has been cancelled. Please message for details.'],
  ])('%s (%s)', (status, method, chat) => {
    expect(statusChatMessage(status, method)).toBe(chat)
  })

  it('unknown statuses get a generic chat message', () => {
    expect(statusChatMessage('weird', 'pickup')).toBe('Order status updated to weird')
  })
})

describe('updateOrderStatus', () => {
  const order = { id: 'order-1', buyer_id: BUYER, seller_id: 'seller-ann', method: 'pickup' }
  const run = (sb, status = 'confirmed') => updateOrderStatus(sb, { order, status, sellerId: 'seller-ann' })

  it('updates the order, messages the buyer and asks the email function to email them', async () => {
    const sb = happyBackend()
    await run(sb, 'ready')

    expect(sb.find('orders', 'update')).toMatchObject([{ payload: { status: 'ready' }, filters: { id: 'order-1' } }])
    expect(sb.find('messages', 'insert')[0].payload).toEqual({
      order_id: 'order-1', sender_id: 'seller-ann', receiver_id: BUYER, body: 'Your order is ready for pickup! 📦',
    })
    expect(sb.invokes.map(i => i.body)).toEqual([{ type: 'order_status', order_id: 'order-1' }])
  })

  // Was KNOWN BUG (item 10): with no error check on the update, a rejected change (RLS,
  // network) still messaged and emailed the buyer "Your order has been confirmed!".
  it('does not post the status message when the status update fails', async () => {
    const sb = happyBackend(q => (q.table === 'orders' && q.op === 'update' ? { error: { message: 'network' } } : undefined))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await run(sb, 'confirmed')
    expect(res.ok).toBe(false)
    expect(sb.find('messages', 'insert')).toHaveLength(0)
    expect(sb.invokes).toHaveLength(0)
  })

  it('treats an update that changed no rows (blocked by RLS or the status rules) as a failure', async () => {
    const sb = happyBackend(q => (q.table === 'orders' && q.op === 'update' ? { data: [] } : undefined))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await run(sb, 'confirmed')).ok).toBe(false)
    expect(sb.find('messages', 'insert')).toHaveLength(0)
    expect(sb.invokes).toHaveLength(0)
  })

  it('still emails the buyer if only the chat message fails (the status did change)', async () => {
    const sb = happyBackend(q => (q.table === 'messages' ? { error: { message: 'rls' } } : undefined))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await run(sb, 'ready')).ok).toBe(true)
    expect(sb.invokes.map(i => i.body)).toEqual([{ type: 'order_status', order_id: 'order-1' }])
  })
})

// ─── Disputes (item 10, step 3) ─────────────────────────────────────────────
describe('resolveDispute', () => {
  const order = { id: 'order-1', buyer_id: BUYER, seller_id: 'seller-ann', method: 'pickup', status: 'disputed' }

  it.each([
    ['resolved', 'completed', 'resolved_by_seller', /resolved/],
    ['refund', 'cancelled', 'refund_offered', /refund has been offered/],
  ])('%s: closes the dispute, then sets the order to %s, then messages the buyer', async (outcome, status, resolution, body) => {
    const sb = happyBackend()
    expect((await resolveDispute(sb, { order, sellerId: 'seller-ann', outcome })).ok).toBe(true)
    expect(sb.calls.map(c => `${c.table}:${c.op}`)).toEqual(['disputes:update', 'orders:update', 'messages:insert'])
    expect(sb.find('disputes', 'update')[0]).toMatchObject({ payload: { status: 'resolved', resolution }, filters: { order_id: 'order-1', status: 'open' } })
    expect(sb.find('orders', 'update')[0].payload).toEqual({ status })
    expect(sb.find('messages', 'insert')[0].payload.body).toMatch(body)
  })

  // Item 21: the buyer is emailed the outcome. The edge function sends the status email
  // for the order's new status ("Order complete" or "Order cancelled").
  it.each(['resolved', 'refund'])('%s: emails the buyer once the order has saved', async outcome => {
    const sb = happyBackend()
    await resolveDispute(sb, { order, sellerId: 'seller-ann', outcome })
    expect(sb.invokes.map(i => [i.name, i.body])).toEqual([['send-notification', { type: 'order_status', order_id: 'order-1' }]])
  })

  it('stops if closing the dispute fails: the order and chat are untouched', async () => {
    const sb = happyBackend(q => (q.table === 'disputes' ? { error: { message: 'network' } } : undefined))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await resolveDispute(sb, { order, sellerId: 'seller-ann', outcome: 'resolved' })).ok).toBe(false)
    expect(sb.calls.map(c => c.table)).toEqual(['disputes'])
    expect(sb.invokes).toHaveLength(0)
  })

  it('stops if the order update fails: no message is posted', async () => {
    const sb = happyBackend(q => (q.table === 'orders' && q.op === 'update' ? { data: [] } : undefined))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await resolveDispute(sb, { order, sellerId: 'seller-ann', outcome: 'refund' })).ok).toBe(false)
    expect(sb.find('messages', 'insert')).toHaveLength(0)
    expect(sb.invokes).toHaveLength(0)
  })
})

describe('reportIssue', () => {
  const order = { id: 'order-1', buyer_id: BUYER, seller_id: 'seller-ann', method: 'pickup', status: 'confirmed' }
  const report = sb => reportIssue(sb, { order, buyerId: BUYER, reason: 'damaged', description: '  Squashed  ' })

  it('saves the dispute, marks the order disputed, messages the seller and asks for the dispute email', async () => {
    const sb = happyBackend()
    expect((await report(sb)).ok).toBe(true)
    expect(sb.calls.map(c => `${c.table}:${c.op}`)).toEqual(['disputes:insert', 'orders:update', 'messages:insert'])
    expect(sb.find('disputes', 'insert')[0].payload).toEqual({ order_id: 'order-1', buyer_id: BUYER, seller_id: 'seller-ann', reason: 'damaged', description: 'Squashed' })
    expect(sb.find('orders', 'update')[0].payload).toEqual({ status: 'disputed' })
    expect(sb.find('messages', 'insert')[0].payload.body).toBe('⚠️ Issue reported: item arrived damaged. "Squashed". Please respond to resolve this.')
    expect(sb.invokes.map(i => i.body)).toEqual([{ type: 'dispute', order_id: 'order-1' }])
  })

  it('stops if saving the dispute fails: the order is not marked disputed and nobody is emailed', async () => {
    const sb = happyBackend(q => (q.table === 'disputes' ? { error: { message: 'rls' } } : undefined))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await report(sb)).ok).toBe(false)
    expect(sb.find('orders', 'update')).toHaveLength(0)
    expect(sb.invokes).toHaveLength(0)
  })

  it('stops if marking the order disputed fails: no message and no email', async () => {
    const sb = happyBackend(q => (q.table === 'orders' && q.op === 'update' ? { error: { message: 'network' } } : undefined))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await report(sb)).ok).toBe(false)
    expect(sb.find('messages', 'insert')).toHaveLength(0)
    expect(sb.invokes).toHaveLength(0)
  })
})
