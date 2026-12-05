import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  testMatch: '*.spec.ts',
  use: { baseURL: 'http://127.0.0.1:4173', viewport: { width: 1440, height: 900 } },
  webServer: { command: 'npm run dev -- --port 4173 --strictPort', url: 'http://127.0.0.1:4173',
    env: { VITE_FLOORMIND_API: process.env.FLOORMIND_TEST_CONTRACT ? '/contract-api' : '' },
  },
})
