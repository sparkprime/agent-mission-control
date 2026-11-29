import { defineConfig } from '@playwright/test';
import { APP_LEG, STATIC_PORT } from './support/config';

/**
 * The suite's root config. Specs run fully parallel, so every test must be
 * independent of the others, and traces are kept only for failures.
 */
export default defineConfig({
  testDir: './specs',
  // Both no-ops without AMC_E2E_COVERAGE=1; with it, the coverage report
  // `npm run coverage` writes is generated after every worker has finished.
  globalSetup: './support/coverage-global-setup.ts',
  globalTeardown: './support/coverage-global-teardown.ts',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  retries: 0,
  workers: process.env.CI ? 4 : undefined,
  reporter: [['list'], ['html', { open: 'never' }]],
  outputDir: './test-results',
  use: {
    baseURL: `http://127.0.0.1:${STATIC_PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'off',
    video: 'off',
  },
  webServer: {
    // Runs with the config file's directory as cwd, hence the relative path.
    command: 'node ./static-server.mjs',
    url: `http://127.0.0.1:${STATIC_PORT}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
    stdout: 'pipe',
  },
  name: `amc-e2e-${APP_LEG}`,
});
