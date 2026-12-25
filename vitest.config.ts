import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  define: { __TRAMA_E2E__: 'false' },
  resolve: { alias: { '@': resolve('src/renderer/src') } },
  test: {
    projects: [
      { extends: true, test: { name: 'unit', include: ['tests/unit/**/*.test.{ts,tsx}'], environment: 'jsdom', testTimeout: 40_000, setupFiles: ['tests/unit/setup.ts'] } },
      { extends: true, test: { name: 'integration', include: ['tests/integration/**/*.test.ts'], environment: 'node', testTimeout: 60_000, hookTimeout: 60_000, maxWorkers: 2 } },
      // Con el modelo de verdad. No entra en `npm test` ni en `verify`: hace falta haberlo preparado.
      { extends: true, test: { name: 'modelo', include: ['tests/modelo/**/*.test.ts'], environment: 'node', fileParallelism: false } }
    ]
  }
})
