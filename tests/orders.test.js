import { describe, it, expect } from 'vitest'
import {
  DELIVERY_FEE, groupCartBySeller, sellerOrderTotal, createOrders, sendOrderEmails,
  newOrderSellerEmail, orderConfirmedBuyerEmail, nextStatuses, statusChatMessage, statusEmail, updateOrderStatus,
} from '../src/lib/orders.js'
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

// What the checkout screen shows: subtotal + one delivery fee (see Cart in App.jsx).
const checkoutTotal = (cart, method) => cart.reduce((a, c) => a + c.item.price * c.qty, 0) + (method === 'delivery' ? DELIVERY_FEE : 0)

// A happy-path backend: inserts succeed with generated ids, profiles have emails, no prefs rows.
function happyBackend(overrides = () => undefined) {
  let n = 0
  return fakeSupabase(q => {
    const o = overrides(q)
    if (o !== undefined) return o
    if (q.table === 'orders' && q.op === 'insert') return { data: { id: `order-${++n}`, ...q.payload } }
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
describe('createOrders', () => {
  it('writes one order and its line items for a single-seller cart', async () => {
    const sb = happyBackend()
    const cart = [{ seller: ann, item: lamington, qty: 2 }, { seller: ann, item: scone, qty: 1 }]
    const res = await createOrders(sb, { buyerId: BUYER, items: cart, method: 'pickup', addr: '' })

    expect(res.ok).toBe(true)
    expect(sb.find('orders', 'insert').map(c => c.payload)).toEqual([
      { buyer_id: BUYER, seller_id: 'seller-ann', method: 'pickup', delivery_address: '', total: 12, notes: '' },
    ])
    expect(sb.find('order_items', 'insert')[0].payload).toEqual([
      { order_id: 'order-1', menu_item_id: 'm-lam', item_name: 'Lamington', quantity: 2, unit_price: 4.5 },
      { order_id: 'order-1', menu_item_id: 'm-scone', item_name: 'Scone', quantity: 1, unit_price: 3 },
    ])
  })

  it('writes one order per seller, each with only that seller\'s items', async () => {
    const sb = happyBackend()
    const cart = [{ seller: ann, item: lamington, qty: 1 }, { seller: bob, item: brownie, qty: 2 }]
    const res = await createOrders(sb, { buyerId: BUYER, items: cart, method: 'pickup', addr: '' })

    expect(res.ok).toBe(true)
    expect(res.placed.map(p => [p.g.seller.id, p.total])).toEqual([['seller-ann', 4.5], ['seller-bob', 10]])
    const itemInserts = sb.find('order_items', 'insert').map(c => c.payload.map(i => [i.order_id, i.menu_item_id]))
    expect(itemInserts).toEqual([[['order-1', 'm-lam']], [['order-2', 'm-brownie']]])
  })

  it('stores the delivery address for delivery orders', async () => {
    const sb = happyBackend()
    await createOrders(sb, { buyerId: BUYER, items: [{ seller: ann, item: scone, qty: 1 }], method: 'delivery', addr: '1 Hay St, Perth' })
    expect(sb.find('orders', 'insert')[0].payload).toMatchObject({ method: 'delivery', delivery_address: '1 Hay St, Perth', total: 11.5 })
  })

  it('fails without writing line items when the order insert fails', async () => {
    const sb = happyBackend(q => (q.table === 'orders' ? { error: { message: 'rls' } } : undefined))
    const res = await createOrders(sb, { buyerId: BUYER, items: [{ seller: ann, item: scone, qty: 1 }], method: 'pickup', addr: '' })
    expect(res.ok).toBe(false)
    expect(sb.find('order_items', 'insert')).toHaveLength(0)
  })

  it('fails when the line-item insert fails', async () => {
    const sb = happyBackend(q => (q.table === 'order_items' ? { error: { message: 'rls' } } : undefined))
    const res = await createOrders(sb, { buyerId: BUYER, items: [{ seller: ann, item: scone, qty: 1 }], method: 'pickup', addr: '' })
    expect(res.ok).toBe(false)
  })

  // ── Known bugs ──
  // Checkout shows ONE $8.50 fee, but each seller's order row adds its own fee,
  // so a 2-seller delivery order stores $8.50 more than the buyer agreed to pay.
  it.fails('KNOWN BUG: stored order totals add up to what the buyer saw at checkout (multi-seller delivery)', async () => {
    const sb = happyBackend()
    const cart = [{ seller: ann, item: lamington, qty: 1 }, { seller: bob, item: brownie, qty: 1 }]
    const res = await createOrders(sb, { buyerId: BUYER, items: cart, method: 'delivery', addr: '1 Hay St' })
    const stored = res.placed.reduce((a, p) => a + p.total, 0)
    expect(stored).toBeCloseTo(checkoutTotal(cart, 'delivery'))
  })

  // Seller A's order is committed, seller B's insert fails, the buyer is told
  // "please try again" with the cart intact — retrying creates a duplicate order for A.
  it.fails('KNOWN BUG: a failed checkout leaves no orders behind (multi-seller partial failure)', async () => {
    const sb = happyBackend(q => (q.table === 'orders' && q.payload?.seller_id === 'seller-bob' ? { error: { message: 'timeout' } } : undefined))
    const cart = [{ seller: ann, item: lamington, qty: 1 }, { seller: bob, item: brownie, qty: 1 }]
    const res = await createOrders(sb, { buyerId: BUYER, items: cart, method: 'pickup', addr: '' })
    expect(res.ok).toBe(false)
    expect(res.placed).toEqual([]) // nothing committed / everything rolled back
  })

  // The order row is written before its items; if the items insert fails the
  // seller is left with an empty order the buyer was told didn't go through.
  it.fails('KNOWN BUG: a failed line-item insert does not leave an empty order row', async () => {
    const sb = happyBackend(q => (q.table === 'order_items' ? { error: { message: 'rls' } } : undefined))
    await createOrders(sb, { buyerId: BUYER, items: [{ seller: ann, item: scone, qty: 1 }], method: 'pickup', addr: '' })
    const deletes = sb.calls.filter(c => c.table === 'orders' && c.op === 'delete')
    expect(deletes).toHaveLength(1)
  })
})

// ─── New-order emails ────────────────────────────────────────────────────────
describe('sendOrderEmails', () => {
  const placedFor = (...groups) => groups.map(([seller, items, total]) => ({ g: { seller, items }, total }))

  it('emails the seller (email_new_order) and the buyer (email_order_update)', async () => {
    const sb = happyBackend()
    await sendOrderEmails(sb, placedFor([ann, [{ item: lamington, qty: 2 }], 9]), 'pickup', BUYER, BUYER_EMAIL)

    expect(sb.invokes.map(i => [i.body.to, i.body.subject])).toEqual([
      ['ann@example.com', '🛒 New order on HomeBaked!'],
      [BUYER_EMAIL, '✅ Order confirmed — HomeBaked'],
    ])
    const prefLookups = sb.find('notification_prefs', 'select').map(c => [c.filters.id, c.columns])
    expect(prefLookups).toEqual([['seller-ann', 'email_new_order'], [BUYER, 'email_order_update']])
  })

  it('sends one seller email and one buyer email per seller', async () => {
    const sb = happyBackend()
    await sendOrderEmails(sb, placedFor([ann, [{ item: lamington, qty: 1 }], 4.5], [bob, [{ item: brownie, qty: 1 }], 5]), 'pickup', BUYER, BUYER_EMAIL)
    expect(sb.emailsTo('ann@example.com')).toHaveLength(1)
    expect(sb.emailsTo('bob@example.com')).toHaveLength(1)
    expect(sb.emailsTo(BUYER_EMAIL)).toHaveLength(2)
  })

  it('still emails the buyer when the seller has no email on file', async () => {
    const sb = happyBackend(q => (q.table === 'profiles' ? { data: { email: null } } : undefined))
    await sendOrderEmails(sb, placedFor([ann, [{ item: scone, qty: 1 }], 3]), 'pickup', BUYER, BUYER_EMAIL)
    expect(sb.invokes.map(i => i.body.to)).toEqual([BUYER_EMAIL])
  })

  it('does not email a seller who has opted out (when their pref is readable)', async () => {
    const sb = happyBackend(q => (q.table === 'notification_prefs' ? { data: { [q.columns]: q.filters.id !== 'seller-ann' } } : undefined))
    await sendOrderEmails(sb, placedFor([ann, [{ item: scone, qty: 1 }], 3]), 'pickup', BUYER, BUYER_EMAIL)
    expect(sb.emailsTo('ann@example.com')).toHaveLength(0)
    expect(sb.emailsTo(BUYER_EMAIL)).toHaveLength(1)
  })

  it('a failure for one seller does not stop emails for the next', async () => {
    const sb = happyBackend(q => { if (q.table === 'profiles' && q.filters.id === 'seller-ann') throw new Error('boom') })
    await expect(sendOrderEmails(sb, placedFor([ann, [{ item: scone, qty: 1 }], 3], [bob, [{ item: brownie, qty: 1 }], 5]), 'pickup', BUYER, BUYER_EMAIL)).resolves.toBeUndefined()
    expect(sb.emailsTo('bob@example.com')).toHaveLength(1)
  })
})

describe('order email content', () => {
  const lines = [{ item: lamington, qty: 2 }, { item: scone, qty: 1 }]

  it('seller email lists items, method and total', () => {
    const { html } = newOrderSellerEmail({ lines, method: 'pickup', total: 12 })
    expect(html).toContain('2× Lamington, 1× Scone')
    expect(html).toContain('📦 Pickup')
    expect(html).toContain('12.00')
  })

  it('buyer email names the seller and labels delivery', () => {
    const { html } = orderConfirmedBuyerEmail({ sellerName: "Ann's Kitchen", lines, method: 'delivery', total: 20.5 })
    expect(html).toContain("Thanks for ordering from <strong>Ann's Kitchen</strong>")
    expect(html).toContain('2× Lamington<br/>1× Scone')
    expect(html).toContain('🚗 Delivery')
  })

  it.fails('KNOWN BUG: totals are shown as money ("$12.00", currently "12.00")', () => {
    expect(newOrderSellerEmail({ lines, method: 'pickup', total: 12 }).html).toContain('$12.00')
  })

  // Item names come straight from the seller's menu form and are pasted into HTML
  // emails unescaped, so a seller can inject markup/links into buyer emails.
  it.fails('KNOWN BUG: user-supplied names are HTML-escaped in emails', () => {
    const evil = { id: 'x', name: '<a href="https://phish.example">Click to claim refund</a>', price: 1 }
    const { html } = orderConfirmedBuyerEmail({ sellerName: '<b>x</b>', lines: [{ item: evil, qty: 1 }], method: 'pickup', total: 1 })
    expect(html).not.toContain('<a href="https://phish.example">')
    expect(html).not.toContain('<b>x</b>')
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

describe('status messages & emails', () => {
  it.each([
    ['confirmed', 'pickup', 'Your order has been confirmed! 🎉', '✅ Order confirmed — HomeBaked'],
    ['ready', 'pickup', 'Your order is ready for pickup! 📦', '📦 Ready for pickup — HomeBaked'],
    ['ready', 'delivery', 'Your order is out for delivery! 🚗', '🚗 Out for delivery — HomeBaked'],
    ['completed', 'pickup', 'Order complete! Thanks for supporting local bakers 🍰', '🍰 Order complete — HomeBaked'],
    ['cancelled', 'delivery', 'Unfortunately this order has been cancelled. Please message for details.', 'Order cancelled — HomeBaked'],
  ])('%s (%s)', (status, method, chat, subject) => {
    expect(statusChatMessage(status, method)).toBe(chat)
    const em = statusEmail(status, method, "Ann's Kitchen")
    expect(em.subject).toBe(subject)
    expect(em.html).toContain("<strong>Ann's Kitchen</strong>")
    expect(em.html).toContain('View Order')
  })

  it('unknown statuses get a generic chat message and no email', () => {
    expect(statusChatMessage('weird', 'pickup')).toBe('Order status updated to weird')
    expect(statusEmail('weird', 'pickup', 'Ann')).toBeNull()
  })
})

describe('updateOrderStatus', () => {
  const order = { id: 'order-1', buyer_id: BUYER, seller_id: 'seller-ann', method: 'pickup' }
  const run = (sb, status = 'confirmed') => updateOrderStatus(sb, { order, status, sellerId: 'seller-ann', sellerName: "Ann's Kitchen" })

  it('updates the order, messages the buyer and emails them', async () => {
    const sb = happyBackend()
    await run(sb, 'ready')

    expect(sb.find('orders', 'update')).toMatchObject([{ payload: { status: 'ready' }, filters: { id: 'order-1' } }])
    expect(sb.find('messages', 'insert')[0].payload).toEqual({
      order_id: 'order-1', sender_id: 'seller-ann', receiver_id: BUYER, body: 'Your order is ready for pickup! 📦',
    })
    expect(sb.find('notification_prefs', 'select')[0]).toMatchObject({ columns: 'email_order_update', filters: { id: BUYER } })
    expect(sb.invokes.map(i => [i.body.to, i.body.subject])).toEqual([[BUYER_EMAIL, '📦 Ready for pickup — HomeBaked']])
  })

  it('skips the email when the buyer has no email on file', async () => {
    const sb = happyBackend(q => (q.table === 'profiles' ? { data: null, error: NO_ROWS } : undefined))
    await run(sb)
    expect(sb.invokes).toHaveLength(0)
    expect(sb.find('messages', 'insert')).toHaveLength(1)
  })

  // No error check on the update: if it's rejected (RLS, network) the buyer is
  // still messaged and emailed "Your order has been confirmed!".
  it.fails('KNOWN BUG: does not notify the buyer when the status update fails', async () => {
    const sb = happyBackend(q => (q.table === 'orders' && q.op === 'update' ? { error: { message: 'network' } } : undefined))
    await run(sb, 'confirmed').catch(() => {})
    expect(sb.find('messages', 'insert')).toHaveLength(0)
    expect(sb.invokes).toHaveLength(0)
  })
})
