import { describe, it, expect } from 'vitest'
import {
  escapeHtml, money, emailHtml, ctaButton, fulfilText, newOrderSellerEmail, orderReceivedBuyerEmail, statusEmail, newMessageEmail, disputeEmail, adminCancelledOrderEmail,
} from '../supabase/functions/_shared/templates.ts'

const APP = 'https://home-bake.pages.dev'
const lines = [{ name: 'Lamington', qty: 2 }, { name: 'Scone', qty: 1 }]

describe('emailHtml / ctaButton', () => {
  it('wraps title and body in the branded template with a link back to the app', () => {
    const html = emailHtml(APP, 'Hello there', '<p>Body text</p>')
    expect(html).toContain('<h2 style="font-size:18px;margin:0 0 12px">Hello there</h2>')
    expect(html).toContain('<p>Body text</p>')
    expect(html).toContain('href="https://home-bake.pages.dev"')
  })

  it('links to whichever site the function is deployed for', () => {
    expect(emailHtml('https://dev.home-bake.pages.dev', 't', 'b')).toContain('>dev.home-bake.pages.dev</a>')
  })

  it('ctaButton links to the app', () => {
    expect(ctaButton(APP, 'View Order')).toMatch(/<a href="https:\/\/home-bake\.pages\.dev"[^>]*>View Order<\/a>/)
  })
})

describe('order email content', () => {
  it('seller email lists items, method and total', () => {
    const { html } = newOrderSellerEmail(APP, { lines, method: 'pickup', total: 12 })
    expect(html).toContain('2× Lamington, 1× Scone')
    expect(html).toContain('📦 Pickup')
  })

  it('buyer email names the seller and labels delivery', () => {
    const { html } = orderReceivedBuyerEmail(APP, { sellerName: 'Ann B', lines, method: 'delivery', total: 20.5 })
    expect(html).toContain('We&#39;ve sent your order to Ann B')
    expect(html).toContain('2× Lamington<br/>1× Scone')
    expect(html).toContain('🚗 Delivery')
  })

  // Order timing: the date and window come from stored values; notes stay in the app (Security).
  it('both order emails show when, and say there is a note without its text', () => {
    const t = { fulfilDate: '2026-12-18', fulfilWindow: 'morning', hasNotes: true }
    const seller = newOrderSellerEmail(APP, { lines, method: 'pickup', total: 12, ...t }).html
    const buyer = orderReceivedBuyerEmail(APP, { sellerName: 'Ann B', lines, method: 'delivery', total: 20.5, ...t }).html
    expect(seller).toContain('<strong>When:</strong> Pickup Fri 18 Dec, Morning (8–12)')
    expect(seller).toContain('The buyer left a note. Open the app to read it.')
    expect(buyer).toContain('<strong>When:</strong> Delivery Fri 18 Dec, Morning (8–12)')
    expect(buyer).toContain('Your note to the kitchen is saved with the order.')
    const plain = newOrderSellerEmail(APP, { lines, method: 'pickup', total: 12 }).html
    expect(plain).not.toContain('When:')
    expect(plain).not.toContain('note')
  })

  it('fulfilText only accepts a real date and a known window', () => {
    expect(fulfilText('pickup', '2026-12-18', 'evening')).toBe('Pickup Fri 18 Dec, Evening (5–8)')
    expect(fulfilText('pickup', '<b>x</b>', 'morning')).toBe('')
    expect(fulfilText('pickup', '2026-12-18', '<script>')).toBe('')
    expect(fulfilText('pickup', null, null)).toBe('')
  })

  // Was KNOWN BUG (item 11): totals are shown as money ("$12.00", currently "12.00")
  it('shows totals as money', () => {
    expect(newOrderSellerEmail(APP, { lines, method: 'pickup', total: 12 }).html).toContain('$12.00')
    expect(orderReceivedBuyerEmail(APP, { sellerName: 'A', lines, method: 'delivery', total: 20.5 }).html).toContain('$20.50')
    expect(money(3)).toBe('$3.00')
  })
})

describe('status emails', () => {
  it.each([
    ['confirmed', 'pickup', '✅ Order confirmed — HomeBaked'],
    ['ready', 'pickup', '📦 Ready for pickup — HomeBaked'],
    ['ready', 'delivery', '🚗 Out for delivery — HomeBaked'],
    ['completed', 'pickup', '🍰 Order complete — HomeBaked'],
    ['cancelled', 'delivery', 'Order cancelled — HomeBaked'],
  ])('%s (%s)', (status, method, subject) => {
    const em = statusEmail(APP, status, method, 'Ann B')!
    expect(em.subject).toBe(subject)
    expect(em.html).toContain('<strong>Ann B</strong>')
    expect(em.html).toContain('View Order')
  })

  it('unknown statuses send no email', () => {
    expect(statusEmail(APP, 'weird', 'pickup', 'Ann')).toBeNull()
  })
})

// Was KNOWN BUG (item 7): user-supplied names are HTML-escaped in emails
describe('escaping user text', () => {
  const evil = '<a href="https://phish.example">Click to claim refund</a>'

  it('escapeHtml replaces & < > " \' with entities', () => {
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;')
    expect(escapeHtml(null)).toBe('')
  })

  it.each([
    ['item names (seller email)', () => newOrderSellerEmail(APP, { lines: [{ name: evil, qty: 1 }], method: 'pickup', total: 1 }).html],
    ['item and seller names (buyer email)', () => orderReceivedBuyerEmail(APP, { sellerName: evil, lines: [{ name: evil, qty: 1 }], method: 'pickup', total: 1 }).html],
    ['seller name (status email)', () => statusEmail(APP, 'confirmed', 'pickup', evil)!.html],
    ['names and message body (message email)', () => newMessageEmail(APP, { recipientFirstName: evil, senderFirstName: evil, orderId: 'abcdef1234', body: evil }).html],
    ['names, reason and description (dispute email)', () => disputeEmail(APP, { sellerFirstName: evil, buyerFirstName: evil, orderId: 'abcdef1234', reason: evil, description: evil }).html],
  ])('escapes %s', (_name, render) => {
    const html = render()
    expect(html).not.toContain('<a href="https://phish.example">')
    expect(html).toContain('&lt;a href=&quot;https://phish.example&quot;&gt;')
  })
})

describe('message and dispute emails', () => {
  it('message email greets the recipient and quotes the message', () => {
    const { subject, html } = newMessageEmail(APP, { recipientFirstName: 'Ann', senderFirstName: 'Bea', orderId: 'abcdef1234567', body: 'Hi!' })
    expect(subject).toBe('💬 New message on HomeBaked')
    expect(html).toContain('Hi Ann,')
    expect(html).toContain('<strong>Bea</strong> sent you a message about order #abcdef12')
    expect(html).toContain('"Hi!"')
  })

  it('dispute email labels the reason', () => {
    const { html } = disputeEmail(APP, { sellerFirstName: 'Ann', buyerFirstName: 'Bea', orderId: 'abcdef1234567', reason: 'not_received', description: 'Never came' })
    expect(html).toContain('<strong>Reason:</strong> order not received')
    expect(html).toContain('"Never came"')
  })
})

// Item 14 (product review E1): the email sent when the buyer PLACES an order must not say
// "Order confirmed" — only the seller's Confirm does that. Expected: a new template
// orderReceivedBuyerEmail(appUrl, { sellerName, lines, method, total }).
describe('order-placed email wording (item 14)', () => {
  // Was KNOWN BUG (item 14)
  it('order-placed email says "Order received" and names the baker', () => {
    const em = orderReceivedBuyerEmail(APP, { sellerName: "Ann's Kitchen", lines, method: 'pickup', total: 12 })
    expect(em.subject).toBe('🧾 Order received — HomeBaked')
    expect(em.html).toContain('We&#39;ve sent your order to Ann&#39;s Kitchen')
    expect(em.html).toContain('will confirm your order soon. We&#39;ll email you when they do.')
    expect(em.html).toContain('$12.00')
  })

  it('the seller\'s Confirm still sends "Order confirmed"', () => {
    expect(statusEmail(APP, 'confirmed', 'pickup', 'Ann')?.subject).toBe('✅ Order confirmed — HomeBaked')
  })
})

describe('admin cancel email (owner decision A)', () => {
  it('tells each side the HomeBaked team cancelled, names the other side, and points to the chat', () => {
    const b = adminCancelledOrderEmail(APP, { recipientRole: 'buyer', orderId: 'abcdef12-xyz', otherName: '<Nell>' })
    expect(b.subject).toBe('Order cancelled — HomeBaked')
    expect(b.html).toContain('cancelled order #abcdef12 from <strong>&lt;Nell&gt;</strong>')
    expect(b.html).toContain("We've sent you a message about it in the app.")
    const sl = adminCancelledOrderEmail(APP, { recipientRole: 'seller', orderId: 'abcdef12-xyz', otherName: null })
    expect(sl.html).toContain('for <strong>the buyer</strong>')
  })
})

describe("delivery fee in order emails (20261214000400)", () => {
  const timing = { fulfilDate: "2026-12-18", fulfilWindow: "morning", hasNotes: false };
  it("delivery shows the stored fee, or Free; pickup shows none", () => {
    const lines = [{ name: "Tart", qty: 1 }];
    expect(newOrderSellerEmail("https://x", { lines, method: "delivery", total: 16, deliveryFee: 6, ...timing }).html).toContain("<strong>Delivery fee:</strong> $6.00");
    expect(orderReceivedBuyerEmail("https://x", { sellerName: "K", lines, method: "delivery", total: 10, deliveryFee: 0, ...timing }).html).toContain("<strong>Delivery fee:</strong> Free");
    expect(newOrderSellerEmail("https://x", { lines, method: "pickup", total: 10, deliveryFee: 0, ...timing }).html).not.toContain("Delivery fee");
  });
});

