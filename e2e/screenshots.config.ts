import { defineConfig } from '@playwright/test';
import baseConfig from './playwright.config';

/** Regenerates `docs/screenshots` from the fake agent: `npm run screenshots`. */
export default defineConfig({
  ...baseConfig,
  testDir: './screenshots',
  fullyParallel: true,
  reporter: [['list']],
  name: 'amc-screenshots',
});
