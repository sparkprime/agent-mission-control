import { coverageGlobalTeardown } from './coverage';

/**
 * Playwright `globalTeardown`, wired in `playwright.config.ts`. A no-op
 * unless `AMC_E2E_COVERAGE=1`; see `coverage.ts` for what it generates.
 */
export default coverageGlobalTeardown;
