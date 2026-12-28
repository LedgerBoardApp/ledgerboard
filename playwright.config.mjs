import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.LEDGERBOARD_HARNESS_PORT ?? 4173);
const baseURL = `http://127.0.0.1:${port}`;
const isCI = Boolean(process.env.CI);

export default defineConfig({
  testDir: 'test/webview/specs',
  testMatch: '**/*.spec.mjs',
  outputDir: 'test-results/webview',
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  workers: isCI ? 4 : undefined,
  timeout: 30_000,
  expect: { timeout: 7_000 },
  reporter: isCI
    ? [['github'], ['html', { open: 'never', outputFolder: 'playwright-report' }], ['list']]
    : [['list']],
  use: {
    baseURL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium-dark',
      testIgnore: ['**/responsive.spec.mjs', '**/smoke.spec.mjs', '**/browser-compat.spec.mjs', '**/visual-baselines.spec.mjs'],
      use: { ...devices['Desktop Chrome'], colorScheme: 'dark' },
    },
    {
      name: 'chromium-light',
      testMatch: ['**/rendering.spec.mjs', '**/label-colors.spec.mjs'],
      use: { ...devices['Desktop Chrome'], colorScheme: 'light' },
    },
    {
      name: 'chromium-narrow',
      testMatch: '**/responsive.spec.mjs',
      use: { ...devices['Desktop Chrome'], viewport: { width: 620, height: 900 } },
    },
    {
      name: 'chromium-visual',
      testMatch: '**/visual-baselines.spec.mjs',
      snapshotPathTemplate: '{testDir}/{testFileDir}/{testFileName}-snapshots/{arg}{ext}',
      use: { ...devices['Desktop Chrome'], browserName: 'chromium', viewport: { width: 1280, height: 720 }, colorScheme: 'light' },
    },
    {
      name: 'chromium-smoke-390-light',
      testMatch: '**/smoke.spec.mjs',
      use: { ...devices['Desktop Chrome'], browserName: 'chromium', viewport: { width: 390, height: 844 }, colorScheme: 'light' },
    },
    {
      name: 'chromium-smoke-390-dark',
      testMatch: '**/smoke.spec.mjs',
      use: { ...devices['Desktop Chrome'], browserName: 'chromium', viewport: { width: 390, height: 844 }, colorScheme: 'dark' },
    },
    {
      name: 'chromium-smoke-768-light',
      testMatch: '**/smoke.spec.mjs',
      use: { ...devices['Desktop Chrome'], browserName: 'chromium', viewport: { width: 768, height: 1024 }, colorScheme: 'light' },
    },
    {
      name: 'chromium-smoke-768-dark',
      testMatch: '**/smoke.spec.mjs',
      use: { ...devices['Desktop Chrome'], browserName: 'chromium', viewport: { width: 768, height: 1024 }, colorScheme: 'dark' },
    },
    {
      name: 'chromium-smoke-1280-light',
      testMatch: ['**/smoke.spec.mjs', '**/browser-compat.spec.mjs'],
      use: { ...devices['Desktop Chrome'], browserName: 'chromium', viewport: { width: 1280, height: 720 }, colorScheme: 'light' },
    },
    {
      name: 'chromium-smoke-1280-dark',
      testMatch: '**/smoke.spec.mjs',
      use: { ...devices['Desktop Chrome'], browserName: 'chromium', viewport: { width: 1280, height: 720 }, colorScheme: 'dark' },
    },
    {
      name: 'chromium-smoke-1920-light',
      testMatch: '**/smoke.spec.mjs',
      use: { ...devices['Desktop Chrome'], browserName: 'chromium', viewport: { width: 1920, height: 1080 }, colorScheme: 'light' },
    },
    {
      name: 'chromium-smoke-1920-dark',
      testMatch: '**/smoke.spec.mjs',
      use: { ...devices['Desktop Chrome'], browserName: 'chromium', viewport: { width: 1920, height: 1080 }, colorScheme: 'dark' },
    },
    {
      name: 'firefox-smoke',
      default: false,
      testMatch: ['**/smoke.spec.mjs', '**/browser-compat.spec.mjs', '**/project-onedrive.spec.mjs', '**/first-paint.spec.mjs'],
      use: { ...devices['Desktop Firefox'], browserName: 'firefox', viewport: { width: 1280, height: 720 }, colorScheme: 'light' },
    },
    {
      name: 'webkit-smoke',
      default: false,
      testMatch: ['**/smoke.spec.mjs', '**/browser-compat.spec.mjs', '**/project-onedrive.spec.mjs', '**/first-paint.spec.mjs'],
      use: { ...devices['Desktop Safari'], browserName: 'webkit', viewport: { width: 1280, height: 720 }, colorScheme: 'light' },
    },
  ],
  webServer: {
    command: 'node test/webview/harness/serve.mjs',
    url: baseURL,
    reuseExistingServer: !isCI,
    stdout: 'ignore',
    stderr: 'pipe',
    timeout: 30_000,
  },
});
