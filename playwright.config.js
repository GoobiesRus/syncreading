import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: 'e2e', timeout: 40000, workers: 6, fullyParallel: true, reporter: 'line',
  use: { baseURL: 'http://localhost:4173/', serviceWorkers: 'block', locale: 'pt-BR' },
  webServer: { command: 'npx vite preview --port 4173 --strictPort', url: 'http://localhost:4173/', reuseExistingServer: false, env: { E2E: '1' } },
})
