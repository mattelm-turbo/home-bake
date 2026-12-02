import { describe, it, expect, vi } from 'vitest'
import { createHandler, FROM } from '../supabase/functions/send-notification/handler.ts'

const resendReply = (body: unknown, status = 200) =>
  vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }))

const post = (body: unknown) =>
  new Request('https://fn.local/send-notification', { method: 'POST', body: JSON.stringify(body) })

describe('send-notification edge function', () => {
  it('forwards to/subject/html to Resend with the API key and FROM address', async () => {
    const fetchImpl = resendReply({ id: 'em_1' })
    await createHandler({ apiKey: 'test-key', fetchImpl })(post({ to: 'a@example.com', subject: 'Hi', html: '<p>x</p>' }))

    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('https://api.resend.com/emails')
    expect(init?.method).toBe('POST')
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer test-key')
    expect(JSON.parse(init?.body as string)).toEqual({ from: FROM, to: 'a@example.com', subject: 'Hi', html: '<p>x</p>' })
  })

  it('returns Resend\'s JSON response', async () => {
    const res = await createHandler({ apiKey: 'k', fetchImpl: resendReply({ id: 'em_1' }) })(post({ to: 'a@example.com', subject: 's', html: 'h' }))
    expect(res.headers.get('Content-Type')).toBe('application/json')
    expect(await res.json()).toEqual({ id: 'em_1' })
  })

  // ── Known bugs: the repo copy has drifted from what's deployed ──
  // The browser calls this via supabase.functions.invoke, which sends a CORS preflight.
  // The deployed version handles OPTIONS; this repo copy calls req.json() on it and throws.
  it.fails('KNOWN BUG: answers the CORS preflight', async () => {
    const res = await createHandler({ apiKey: 'k', fetchImpl: resendReply({}) })(new Request('https://fn.local/x', { method: 'OPTIONS' }))
    expect(res.ok).toBe(true)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeTruthy()
  })

  it.fails('KNOWN BUG: sets CORS headers on the POST response', async () => {
    const res = await createHandler({ apiKey: 'k', fetchImpl: resendReply({ id: 'em_1' }) })(post({ to: 'a@example.com', subject: 's', html: 'h' }))
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeTruthy()
  })

  // A Resend rejection (bad address, unverified domain, rate limit) comes back as HTTP 200,
  // so the app's sendEmail can never tell an email failed.
  it.fails('KNOWN BUG: passes through Resend\'s error status', async () => {
    const res = await createHandler({ apiKey: 'k', fetchImpl: resendReply({ message: 'domain not verified' }, 403) })(post({ to: 'a@example.com', subject: 's', html: 'h' }))
    expect(res.status).toBe(403)
  })

  it.fails('KNOWN BUG: returns a 4xx (not a crash) for a malformed body', async () => {
    const res = await createHandler({ apiKey: 'k', fetchImpl: resendReply({}) })(new Request('https://fn.local/x', { method: 'POST', body: 'not json' }))
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(res.status).toBeLessThan(500)
  })
})
