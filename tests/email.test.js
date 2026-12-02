import { describe, it, expect } from 'vitest'
import { sendEmail, sendEmailIfEnabled, emailHtml, ctaButton } from '../src/lib/email.js'
import { fakeSupabase, NO_ROWS } from './fakeSupabase.js'

describe('emailHtml', () => {
  it('wraps title and body in the branded template with a link back to the app', () => {
    const html = emailHtml('Hello there', '<p>Body text</p>')
    expect(html).toContain('<h2 style="font-size:18px;margin:0 0 12px">Hello there</h2>')
    expect(html).toContain('<p>Body text</p>')
    expect(html).toContain('href="https://home-bake.pages.dev"')
  })

  it('ctaButton links to the app', () => {
    expect(ctaButton('View Order')).toMatch(/<a href="https:\/\/home-bake\.pages\.dev"[^>]*>View Order<\/a>/)
  })
})

describe('sendEmail', () => {
  it('invokes the send-notification edge function with to/subject/html', async () => {
    const sb = fakeSupabase()
    await sendEmail(sb, 'a@example.com', 'Subj', '<p>x</p>')
    expect(sb.invokes).toEqual([{ name: 'send-notification', body: { to: 'a@example.com', subject: 'Subj', html: '<p>x</p>' } }])
  })

  it('never throws, even if the edge function call throws', async () => {
    const sb = fakeSupabase(undefined, () => { throw new Error('network down') })
    await expect(sendEmail(sb, 'a@example.com', 'S', 'h')).resolves.toBeUndefined()
    expect(console.error).toHaveBeenCalled()
  })

  // supabase-js `functions.invoke` resolves with { error } on a non-2xx; it does not throw.
  it.fails('KNOWN BUG: reports an edge-function error response (currently logged as a normal response)', async () => {
    const sb = fakeSupabase(undefined, () => ({ data: null, error: new Error('Edge Function returned a non-2xx status code') }))
    await sendEmail(sb, 'a@example.com', 'S', 'h')
    expect(console.error).toHaveBeenCalled()
  })
})

describe('sendEmailIfEnabled', () => {
  const prefRow = value => q => (q.table === 'notification_prefs' ? { data: { email_new_order: value } } : undefined)

  it('looks up the recipient\'s own pref column by user id', async () => {
    const sb = fakeSupabase(prefRow(true))
    await sendEmailIfEnabled(sb, 'user-1', 'email_new_order', 'u@example.com', 'S', 'h')
    expect(sb.calls[0]).toMatchObject({ table: 'notification_prefs', op: 'select', columns: 'email_new_order', filters: { id: 'user-1' }, single: true })
  })

  it('sends when the pref is on', async () => {
    const sb = fakeSupabase(prefRow(true))
    await sendEmailIfEnabled(sb, 'user-1', 'email_new_order', 'u@example.com', 'S', 'h')
    expect(sb.invokes).toHaveLength(1)
  })

  it('does not send when the pref is off', async () => {
    const sb = fakeSupabase(prefRow(false))
    await sendEmailIfEnabled(sb, 'user-1', 'email_new_order', 'u@example.com', 'S', 'h')
    expect(sb.invokes).toHaveLength(0)
  })

  it('sends by default when the user has no prefs row', async () => {
    const sb = fakeSupabase(q => (q.table === 'notification_prefs' ? { error: NO_ROWS } : undefined))
    await sendEmailIfEnabled(sb, 'user-1', 'email_new_order', 'u@example.com', 'S', 'h')
    expect(sb.invokes).toHaveLength(1)
  })

  it('skips without querying when there is no email address', async () => {
    const sb = fakeSupabase(prefRow(true))
    await sendEmailIfEnabled(sb, 'user-1', 'email_new_order', null, 'S', 'h')
    expect(sb.calls).toHaveLength(0)
    expect(sb.invokes).toHaveLength(0)
  })

  it('never throws', async () => {
    const sb = fakeSupabase(() => { throw new Error('boom') })
    await expect(sendEmailIfEnabled(sb, 'u', 'email_new_order', 'u@example.com', 'S', 'h')).resolves.toBeUndefined()
  })

  // RLS on notification_prefs is "Users can view own prefs (auth.uid() = id)". The client
  // always looks up the *other* party's prefs (buyer -> seller on a new order, seller -> buyer
  // on a status change), so RLS returns zero rows — indistinguishable from "no row" — and the
  // email is sent anyway. Opt-outs for email_new_order / email_order_update (status changes),
  // email_new_message and email_dispute are never honoured. Needs a server-side check.
  it.todo('KNOWN BUG: honour other users\' opt-outs (needs a server-side check — client cannot read their prefs row)')
})
