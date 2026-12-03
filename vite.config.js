import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Test settings live in vitest.config.js.
export default defineConfig({
  plugins: [react()],
})
