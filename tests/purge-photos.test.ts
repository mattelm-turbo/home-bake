import { describe, expect, it, vi } from 'vitest'
import { createHandler } from '../supabase/functions/purge-photos/handler.ts'

const make = (paths: string[] | null) => {
  const db = { due: vi.fn(async () => paths), remove: vi.fn(async () => {}), done: vi.fn(async () => 1) }
  const send = (headers: Record<string, string> = { 'x-job-key': 'k' }, method = 'POST') => createHandler(db)(new Request('https://x.test', { method, headers }))
  return { db, send }
}

describe('purge-photos', () => {
  it('removes what is due in batches of 100, then clears the reports', async () => {
    const { db, send } = make(Array.from({ length: 150 }, (_, n) => `p${n}`))
    const r = await send()
    expect([r.status, await r.json()]).toEqual([200, { removed: 150, reports_cleared: 1 }])
    expect(db.remove.mock.calls.map(c => (c as unknown as [string[]])[0].length)).toEqual([100, 50])
  })
  it('refuses a missing or wrong key and other methods', async () => {
    const { db, send } = make(null)
    expect([(await send({})).status, (await send()).status, (await send(undefined, 'GET')).status]).toEqual([403, 403, 405])
    expect(db.remove).not.toHaveBeenCalled()
  })
  it('keeps the paths when removing fails, so the next run retries', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { db, send } = make(['a'])
    db.remove.mockRejectedValue(new Error('storage down'))
    expect((await send()).status).toBe(500)
    expect(db.done).not.toHaveBeenCalled()
    quiet.mockRestore()
  })
})
