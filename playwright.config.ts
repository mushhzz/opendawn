import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  workers: 2,
  timeout: 30000,
  expect: { timeout: 5000 },
  reporter: 'list',
  use: {
    headless: true,
    browserName: process.env.OPENDAWN_BROWSER === 'webkit' ? 'webkit' : 'chromium',
    viewport: { width: 1440, height: 810 },
    locale: 'en-US',
    timezoneId: 'Australia/Melbourne',
    colorScheme: 'light',
    screenshot: 'only-on-failure',
    trace: 'off',
    acceptDownloads: true,
  },
})
