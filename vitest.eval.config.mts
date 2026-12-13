import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

/** Evaluation runs against real models: `npm run eval`, `eval:report`, `eval:judges`. */
export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    include: ['src/eval/live/**/*.eval.ts'],
    testTimeout: 14 * 24 * 60 * 60 * 1000,
    env: { MASTRA_TELEMETRY_DISABLED: '1' },
  },
})
