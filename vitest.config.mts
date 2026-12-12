import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    // On an empty database Mastra first creates its own tables, so the database tests can exceed 5 s.
    testTimeout: 30_000,
    env: { MASTRA_TELEMETRY_DISABLED: '1' },
  },
})
