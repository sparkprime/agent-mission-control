import type { BrowserContext, Page } from '@playwright/test';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MCR } from 'monocart-coverage-reports';
import type { CoverageReport, CoverageReportOptions } from 'monocart-coverage-reports';
import { APP_ORIGIN } from './config';

/**
 * Chromium V8 coverage for the suite, behind `AMC_E2E_COVERAGE=1`
 * (`npm run coverage`). Without the env var every export here is a no-op
 * and the suite behaves exactly as before.
 *
 * Playwright workers are separate Node processes, so collection follows
 * MCR's multi-process workflow: the global setup empties a shared cache
 * under `coverage/`, each worker adds its pages' V8 entries to it through
 * `add()`, and the global teardown generates the report from every worker's
 * entries. All paths are absolute because the workers and the globals run
 * with the config directory (`e2e/`) as their working directory.
 *
 * A coverage run drives the development leg: the production build carries
 * no source maps, so its coverage could not be mapped back to `src/`.
 */

/** `1` collects coverage; unset (or any other value) runs the suite plain. */
const ENABLED = process.env.AMC_E2E_COVERAGE === '1';

/**
 * The repo root, resolved from this file at `e2e/support/`. `__dirname`, not
 * `import.meta.url`: both loaders load this file as CommonJS — Playwright's
 * babel transform in the workers, and Node's own type-stripping `require()`
 * for the global hooks, where `import.meta` is a syntax error.
 */
const ROOT = path.resolve(__dirname, '../..');
/** Where the report and the shared `.cache` the workers fill live. */
const OUTPUT_DIR = path.join(ROOT, 'coverage');
/** The build output the static server serves, and where source maps are read. */
const DIST = path.join(ROOT, 'dist/agent-mission-control/browser');

/** Shared by the workers (which add) and the main process (which cleans and generates). */
const OPTIONS: CoverageReportOptions = {
  name: 'agent-mission-control e2e',
  outputDir: OUTPUT_DIR,
  // Report paths read `src/app/...`; the globals run from `e2e/`.
  baseDir: ROOT,
  // The workers share one cache: an instance in a worker must never empty it.
  cleanCache: false,
  reports: ['v8', 'console-summary'],
  // Only the scripts the static server loaded, not init-script probes or about:blank.
  entryFilter: (entry) => entry.url.startsWith(`${APP_ORIGIN}/`),
  // Only the app's own sources; Angular and its dependencies are out of scope.
  sourceFilter: '**/src/app/**',
  // Source maps from the build output, so nothing here needs the static server
  // up: workers may collect while it runs, but the teardown generates after.
  sourceMapResolver: async (url, defaultResolver) => {
    const { origin, pathname } = new URL(url);
    if (origin !== APP_ORIGIN) return defaultResolver(url);
    try {
      return await readFile(path.join(DIST, decodeURIComponent(pathname)), 'utf8');
    } catch {
      // A build without source maps (the production leg): let the default
      // resolver report it, and the empty report says so.
      return defaultResolver(url);
    }
  },
};

let instance: CoverageReport | undefined;

/** One MCR instance per process; workers add through it, the globals clean and generate. */
function mcr(): CoverageReport {
  return (instance ??= MCR(OPTIONS));
}

// ---------------------------------------------------------------------------
// Collection (worker side)
// ---------------------------------------------------------------------------

/** A test's coverage collector, returned by `pageCoverage`. */
export interface ContextCoverage {
  /** Stop and add coverage of every tracked page that is still open. */
  collect(): Promise<void>;
}

/**
 * Instruments every page the context creates, so the fixture's own page and
 * any page a spec opens beside it are all collected. Call before the fixture
 * creates its page, so `context.on('page')` sees it too. Returns `null` —
 * and does nothing — when coverage is off.
 */
export function pageCoverage(context: BrowserContext): ContextCoverage | null {
  if (!ENABLED) return null;
  const tracked = new Set<Page>();
  context.on('page', (page) => {
    tracked.add(page);
    // `resetOnNavigation: false`: a spec that reloads or navigates keeps what
    // has run so far; the suite's own routing never resets.
    void page.coverage.startJSCoverage({ resetOnNavigation: false }).catch(() => {
      console.warn(`[coverage] JS coverage did not start: ${page.url()}`);
    });
    // A page a spec closes mid-test is collected first: after the close the
    // renderer, and its coverage, are gone. The fixture page is collected by
    // `collect()` before this, so its patched close collects nothing.
    const close = page.close.bind(page);
    page.close = async (...args: Parameters<Page['close']>) => {
      await collectPage(tracked, page);
      return close(...args);
    };
  });
  return {
    async collect() {
      for (const page of [...tracked]) await collectPage(tracked, page);
    },
  };
}

/** Stops one page's coverage and adds it to the shared cache; once per page. */
async function collectPage(tracked: Set<Page>, page: Page): Promise<void> {
  if (!tracked.delete(page)) return;
  try {
    const entries = await page.coverage.stopJSCoverage();
    await mcr().add(entries);
  } catch (error) {
    console.warn(`[coverage] a page could not be collected: ${error}`);
  }
}

// ---------------------------------------------------------------------------
// Report generation (main process)
// ---------------------------------------------------------------------------

/** Playwright `globalSetup`: empties the shared cache before the workers fill it. */
export async function coverageGlobalSetup(): Promise<void> {
  if (!ENABLED) return;
  mcr().cleanCache();
  console.log('[coverage] on: workers collect into coverage/.cache (AMC_E2E_COVERAGE=1)');
}

/**
 * Playwright `globalTeardown`: generates `coverage/index.html` from the cache
 * every worker filled, and `coverage/never-loaded.txt` listing the `src/app`
 * files no page of the run loaded, split by whether the build emitted code
 * from them (see `writeNeverLoaded`).
 */
export async function coverageGlobalTeardown(): Promise<void> {
  if (!ENABLED) return;
  const results = await mcr().generate();
  if (!results || results.files.length === 0) {
    console.warn(
      '[coverage] no coverage data reached the report — did the run use the development leg?',
    );
    return;
  }
  console.log(`[coverage] ${results.files.length} files: coverage/index.html`);
  await writeNeverLoaded(results.files.map((file) => file.sourcePath));
}

/**
 * `src/app` TypeScript files absent from the report were never loaded by any
 * page, and the build's source maps say which of them the build emitted code
 * from, so the list splits:
 *
 * - emitted, never loaded: runtime code in a chunk no spec exercised — a
 *   spec away from coverage, or dead if nothing routes there;
 * - not emitted at all: types only, or nothing references them — coverage
 *   cannot see these whether used or dead, so they are listed, never judged.
 */
async function writeNeverLoaded(sourcePaths: string[]): Promise<void> {
  const reported = new Set(
    sourcePaths.map((sourcePath) => path.relative(ROOT, path.resolve(ROOT, sourcePath))),
  );
  const neverLoaded = (await listTree(path.join(ROOT, 'src/app'))).filter(
    (file) => file.endsWith('.ts') && !reported.has(file),
  );
  if (neverLoaded.length === 0) {
    console.log('[coverage] every src/app TypeScript file was loaded by some page');
    return;
  }
  const emitted = await emittedSources();
  const candidates = neverLoaded.filter((file) => emitted.has(file));
  const invisible = neverLoaded.filter((file) => !emitted.has(file));
  const lines = ['# src/app TypeScript files no page of this run loaded.', ''];
  if (candidates.length > 0) {
    lines.push(
      '# Runtime code the build emitted, in a chunk no spec exercised:',
      '# a spec away from coverage, or dead if nothing routes there.',
      ...candidates,
      '',
    );
  }
  if (invisible.length > 0) {
    lines.push(
      '# No runtime code in the build at all — types only, or nothing references',
      '# them: coverage cannot see these whether used or dead.',
      ...invisible,
      '',
    );
  }
  await writeFile(path.join(OUTPUT_DIR, 'never-loaded.txt'), lines.join('\n'), 'utf8');
  console.log(
    `[coverage] ${neverLoaded.length} src/app file(s) never loaded: never-loaded.txt` +
      ` (${candidates.length} with emitted runtime code, ${invisible.length} invisible to coverage)`,
  );
}

/**
 * The sources every JS source map in the build names — project-root-relative,
 * like the report paths — that is, every file the build emitted code from.
 * A file absent from all of them contributed nothing: types only, or nothing
 * reachable references it.
 */
async function emittedSources(): Promise<Set<string>> {
  const sources = new Set<string>();
  const maps = (await listTree(DIST)).filter((file) => file.endsWith('.js.map'));
  for (const map of maps) {
    const parsed = JSON.parse(await readFile(path.join(ROOT, map), 'utf8')) as {
      sources: string[];
    };
    for (const source of parsed.sources) sources.add(path.normalize(source));
  }
  return sources;
}

/** Every file under `dir`, as repo-root-relative paths. */
async function listTree(dir: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await listTree(full)));
    else if (entry.isFile()) files.push(path.relative(ROOT, full));
  }
  return files;
}
