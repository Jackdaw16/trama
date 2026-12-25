import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests/e2e', testMatch: '*.spec.ts', workers: 1, fullyParallel: false, retries: 0, timeout: 90_000, expect: { timeout: 10_000 },
  outputDir: 'test-results', reporter: [['list']]
})
