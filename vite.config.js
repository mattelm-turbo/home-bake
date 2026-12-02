import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    include: ['tests/**/*.test.{js,ts}'],
    setupFiles: ['tests/setup.js'],
    restoreMocks: true,
  },
})
