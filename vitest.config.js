import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// One config for both suites:
//   tests/**      unit tests for src/lib and the send-notification edge function
//   src/**        App-level tests that render App.jsx against a fake Supabase (jsdom)
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.{js,ts}', 'src/**/*.test.{js,jsx}'],
    setupFiles: ['./tests/setup.js', './src/test/setup.js'],
    restoreMocks: true,
  },
})
