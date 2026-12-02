import { beforeEach, vi } from 'vitest'

// The app logs heavily; keep test output readable. Tests can still assert on these spies.
beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
