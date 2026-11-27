import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.WS_E2E_PORT || 5181);
const host = 'http://127.0.0.1:' + port;
const executablePath = process.env.WS_CHROME_EXECUTABLE;
const directBrowser = executablePath ? { launchOptions: { executablePath } } : {};
export default defineConfig({
  testDir: './tests/e2e',
  workers: 2,
  use: { baseURL: host, trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], ...directBrowser } },
    { name: 'android-viewport', testIgnore: '**/passkey.spec.ts', use: { ...devices['Pixel 7'], ...directBrowser } },
    { name: 'iphone-webkit', testIgnore: '**/passkey.spec.ts', use: { ...devices['iPhone 13'], browserName: 'webkit' } },
  ],
  webServer: process.env.WS_E2E_OWN_SERVER === '1' ? undefined : {
    command: 'node node_modules/vite/bin/vite.js apps/web --config apps/web/vite.config.ts --mode demo --host 127.0.0.1 --port ' + port + ' --strictPort',
    url: host, reuseExistingServer: false, timeout: 30_000,
  },
});
