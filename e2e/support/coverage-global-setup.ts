import { coverageGlobalSetup } from './coverage';

/**
 * Playwright `globalSetup`, wired in `playwright.config.ts`. A no-op unless
 * `AMC_E2E_COVERAGE=1`; see `coverage.ts` for what a coverage run does.
 */
export default coverageGlobalSetup;
