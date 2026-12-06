import { test as base, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { FakeAgentServer, startFakeAgentServer } from './fake-agent/server';
import type { AgentOracleKind } from './fake-agent/wire';
import { pageCoverage } from './support/coverage';
import { APP_ORIGIN } from './support/config';

/**
 * The base `test` every spec imports. It provides the worker-scoped fake agent
 * (`agent`, reset before every test), the generic oracles, `settled()`, and the
 * `allow` and `oracle` fixtures.
 *
 * The oracles are always on. The `page` fixture installs the listeners, and the
 * checks run when the test body ends, before the context closes; anything that
 * fired and was not declared via `allow` fails the test with one
 * `[oracle: <kind>]` block per kind. Specs add intent-level assertions on top
 * and cannot opt out of the baseline.
 *
 * | Kind                             | Fires on                                                         | Catches                                          |
 * | -------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------ |
 * | `page-error`                     | `pageerror`                                                      | uncaught exceptions, rejections                  |
 * | `console-error`                  | `console.error` (see below)                                      | Angular errors, dev-mode checks                  |
 * | `csp`                            | `securitypolicyviolation`                                        | sanitiser, resource-loading regressions          |
 * | `crash`                          | `crash`                                                          | out-of-memory, renderer death                    |
 * | `renderer`                       | `evaluate` slower than `evaluateBoundMs`                         | a synchronous loop holding the tab               |
 * | `longtask-per`, `longtask-total` | `long-animation-frame` over budget                               | CPU storms that never touch the wire             |
 * | `off-origin`                     | a request off the app origin (not ws, data, blob, the agent server) | automatic remote fetches, stray calls            |
 * | `failed-same-origin`             | `requestfailed` on the app origin                                | missing assets (navigation aborts ignored)       |
 * | `rpc-cap`                        | agent side: a method over its call cap                           | request storms of any method                     |
 * | `unhandled-rpc`                  | agent side: "method not found", or a non-JSON frame              | calls the agent never advertised                 |
 * | `duplicate-request`              | agent side: same method and params in flight twice on one socket | racing duplicate opens                           |
 * | `socket-close`                   | agent side: an undeclared close by the app                       | the app dropping its own socket, reconnect churn |
 *
 * The agent-side kinds are recorded by `fake-agent/wire.ts`. `crash`,
 * `renderer`, `off-origin` and `failed-same-origin` have no `allow` escape.
 * `console-error` ignores messages the browser prints for conditions specs
 * inject on purpose: a refused WebSocket handshake, the bare `ERROR Event`
 * Angular logs after it, and resource-load failures (which `failed-same-origin`
 * covers).
 *
 * The probes and listeners live in the test, not the app: the app carries no
 * test hooks.
 */

// ---------------------------------------------------------------------------
// Budgets (generous; tighten from what the suite observes)
// ---------------------------------------------------------------------------

const BUDGETS = {
  /** `settled()`: how long the wire must have been quiet. */
  quietWindowMs: 500,
  /** `settled()`: poll interval. */
  settlePollMs: 50,
  /** `settled()`: overall deadline. */
  settleTimeoutMs: 30_000,
  /** Renderer wedge: an `evaluate` round trip must beat this. */
  evaluateBoundMs: 1_000,
  /** Long tasks: default per-task budget. */
  longTaskPerTaskMs: 1_000,
  /** Long tasks: default per-test total budget. */
  longTaskTotalMs: 15_000,
} as const;

// ---------------------------------------------------------------------------
// Violations
// ---------------------------------------------------------------------------

export type OracleKind =
  | AgentOracleKind
  | 'page-error'
  | 'console-error'
  | 'csp'
  | 'longtask-per'
  | 'longtask-total'
  | 'off-origin'
  | 'failed-same-origin'
  | 'crash'
  | 'renderer';

export interface Violation {
  kind: OracleKind;
  detail: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Page-side oracle registry, one per test. */
export class OracleState {
  readonly violations: Violation[] = [];
  longTaskPerTaskMs: number = BUDGETS.longTaskPerTaskMs;
  longTaskTotalMs: number = BUDGETS.longTaskTotalMs;
  private longTaskTotal = 0;
  private longTaskTotalRecorded = false;
  readonly allowed = {
    consoleError: [] as RegExp[],
    pageError: [] as RegExp[],
    csp: [] as RegExp[],
  };

  record(kind: OracleKind, detail: string): void {
    this.violations.push({ kind, detail });
  }

  acknowledge(kind: OracleKind, pattern?: RegExp): void {
    for (let i = this.violations.length - 1; i >= 0; i--) {
      const v = this.violations[i];
      if (v.kind === kind && (pattern === undefined || pattern.test(v.detail))) {
        this.violations.splice(i, 1);
      }
    }
  }

  noteLongTask(duration: number): void {
    if (duration > this.longTaskPerTaskMs) {
      this.record(
        'longtask-per',
        `a long task of ${duration}ms (budget ${this.longTaskPerTaskMs}ms)`,
      );
    }
    this.longTaskTotal += duration;
    if (!this.longTaskTotalRecorded && this.longTaskTotal > this.longTaskTotalMs) {
      this.longTaskTotalRecorded = true;
      this.record(
        'longtask-total',
        `long tasks totalled ${this.longTaskTotal}ms (budget ${this.longTaskTotalMs}ms)`,
      );
    }
  }

  /** Page-side violations not covered by a declared allowance. */
  unallowed(): Violation[] {
    return this.violations.filter((v) => {
      switch (v.kind) {
        case 'console-error':
          return !this.allowed.consoleError.some((re) => re.test(v.detail));
        case 'page-error':
          return !this.allowed.pageError.some((re) => re.test(v.detail));
        case 'csp':
          return !this.allowed.csp.some((re) => re.test(v.detail));
        default:
          return true;
      }
    });
  }
}

// ---------------------------------------------------------------------------
// In-page probes (installed with addInitScript before any app code)
// ---------------------------------------------------------------------------

/** CSP violation probe: reports over console. */
const CSP_PROBE = `
(() => {
  try {
    document.addEventListener('securitypolicyviolation', (e) => {
      console.log('[amc-csp] ' + [e.violatedDirective, e.blockedURI, e.sample].filter(Boolean).join(' '));
    });
  } catch {}
})();
`;

/** Long-task probe: reports blocking frame durations over console. */
const LONGTASK_PROBE = `
(() => {
  try {
    // 'long-animation-frame', not 'longtask': the headless shell reports
    // longtask durations as 0, while LoAF carries the real blocking
    // duration — same signal, honest numbers in both headed and headless.
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        console.log('[amc-longtask] ' + Math.round(entry.duration));
      }
    }).observe({ type: 'long-animation-frame', buffered: true });
  } catch {}
})();
`;

// ---------------------------------------------------------------------------
// Page-side oracle listeners
// ---------------------------------------------------------------------------

function isSameOrigin(url: string): boolean {
  try {
    return new URL(url).origin === APP_ORIGIN;
  } catch {
    return false;
  }
}

function isWebSocket(url: string): boolean {
  try {
    const protocol = new URL(url).protocol;
    return protocol === 'ws:' || protocol === 'wss:';
  } catch {
    return false;
  }
}

/**
 * The agent server's own endpoints are transport, like its sockets: the ticket
 * exchange goes there over http(s). Compared by address (host and port), not
 * origin, because the derived ticket URL flips the scheme (ws -> https).
 */
function isAgentAddress(url: string, agent: FakeAgentServer): boolean {
  try {
    const parsed = new URL(url);
    const agentUrl = new URL(agent.origin());
    return parsed.hostname === agentUrl.hostname && parsed.port === agentUrl.port;
  } catch {
    return false;
  }
}

function attachPageOracles(page: Page, agent: FakeAgentServer, state: OracleState): void {
  page.on('pageerror', (error) => {
    state.record('page-error', error.message);
  });
  page.on('crash', () => {
    // Recorded, and every later interaction with the dead renderer fails
    // naturally; the teardown reports the violation by name.
    state.record('crash', 'the renderer crashed (out of memory?)');
  });
  page.on('console', (message) => {
    const text = message.text();
    if (text.startsWith('[amc-csp] ')) {
      state.record('csp', text.slice('[amc-csp] '.length));
      return;
    }
    if (text.startsWith('[amc-longtask] ')) {
      const duration = Number(text.slice('[amc-longtask] '.length));
      if (Number.isFinite(duration)) state.noteLongTask(duration);
      return;
    }
    if (message.type() === 'error') {
      // Browser-generated network-condition logs: a refused or failed
      // WebSocket handshake (asserted through the UI error state), the bare
      // "ERROR Event" Angular prints for the failed socket events that
      // follow it, and resource-load failures (covered by the
      // failed-request oracle) are conditions the specs inject, not app
      // errors.
      if (/^WebSocket connection to /.test(text)) return;
      if (/^ERROR Event\b/.test(text)) return;
      if (/^Failed to load resource/.test(text)) return;
      state.record('console-error', text);
    }
  });
  page.on('request', (request) => {
    const url = request.url();
    if (isWebSocket(url) || isSameOrigin(url) || isAgentAddress(url, agent)) return;
    try {
      const protocol = new URL(url).protocol;
      if (protocol.startsWith('data:') || protocol.startsWith('blob:')) return;
    } catch {
      // fall through to the violation
    }
    state.record('off-origin', `${url} — the app fetched off-origin without being asked to`);
  });
  page.on('requestfailed', (request) => {
    const url = request.url();
    if (!isSameOrigin(url)) return;
    // Aborts caused by navigation are not failures.
    if (/NS_ERROR_ABORT|ERR_ABORTED/i.test(request.failure()?.errorText ?? '')) return;
    state.record(
      'failed-same-origin',
      `${url} failed: ${request.failure()?.errorText ?? '(unknown)'}`,
    );
  });
}

/**
 * Install the page-side oracle listeners on a spec-opened page. The
 * `page` fixture installs them on its own page; a spec that opens further
 * pages in the same context (two tabs against one agent) must attach them
 * itself so those pages are watched too.
 */
export function attachOracles(page: Page, agent: FakeAgentServer, state: OracleState): void {
  attachPageOracles(page, agent, state);
}

/** A bounded evaluate round trip: is the renderer responsive? */
async function rendererResponsive(page: Page, timeoutMs: number): Promise<boolean> {
  const probe = page.evaluate('1').then(
    () => true,
    () => true, // a closing page is not a wedge
  );
  const bound = sleep(timeoutMs).then(() => false);
  return Promise.race([probe, bound]);
}

async function finishOracles(
  page: Page,
  agent: FakeAgentServer,
  state: OracleState,
): Promise<void> {
  // Renderer wedge at teardown: a synchronous loop still holding the tab.
  if (!(await rendererResponsive(page, BUDGETS.evaluateBoundMs))) {
    state.record(
      'renderer',
      `a page.evaluate round trip did not complete within ${BUDGETS.evaluateBoundMs}ms — the renderer appears wedged`,
    );
  }
  const grouped = new Map<string, string[]>();
  for (const v of [...state.unallowed(), ...agent.unallowedViolations()]) {
    const list = grouped.get(v.kind) ?? [];
    list.push(v.detail);
    grouped.set(v.kind, list);
  }
  if (grouped.size === 0) return;
  const lines = [...grouped.entries()].map(
    ([kind, details]) => `[oracle: ${kind}]\n    ${details.join('\n    ')}`,
  );
  throw new Error(`generic oracles fired:\n${lines.join('\n')}`);
}

// ---------------------------------------------------------------------------
// The fixtures
// ---------------------------------------------------------------------------

export interface Allow {
  /** Allow matching `console.error` texts (Angular dev-mode checks, app errors). */
  consoleError(pattern: RegExp): void;
  /** Allow matching uncaught page errors. */
  pageError(pattern: RegExp): void;
  /** Allow CSP violations matching `pattern` (or any). */
  csp(pattern?: RegExp): void;
  /** Raise the long-task budgets for this test. */
  longTasks(budget?: { perTaskMs?: number; totalMs?: number }): void;
  /** Raise the per-method RPC call cap for this test (see the fake agent's README). */
  rpcCap(method: string, cap: number): void;
  /** Allow unhandled-RPC violations matching `pattern` (or any). */
  unhandledRpc(pattern?: RegExp): void;
  /**
   * Declare that this test expects agent-side socket closes: a reload or
   * navigation away (the app closes its own socket), a UI disable or delete,
   * a rejected-at-connect agent. Unexpected closes still violate.
   */
  socketClose(): void;
  /** Declare that duplicate in-flight requests are expected here. */
  duplicateRequest(): void;
}

export interface Oracle {
  /** All recorded violations so far, page- and agent-side. */
  violations(): Violation[];
  /** Wait for a violation of `kind` to be recorded (used by the oracle proof spec). */
  expectViolation(kind: OracleKind, pattern?: RegExp): Promise<void>;
  /** Remove recorded violations so the teardown does not fail on them. */
  acknowledge(kind: OracleKind, pattern?: RegExp): void;
}

function makeAllow(agent: FakeAgentServer, state: OracleState): Allow {
  return {
    consoleError: (pattern) => state.allowed.consoleError.push(pattern),
    pageError: (pattern) => state.allowed.pageError.push(pattern),
    csp: (pattern) => state.allowed.csp.push(pattern ?? /.*/),
    longTasks: (budget) => {
      if (budget?.perTaskMs) state.longTaskPerTaskMs = budget.perTaskMs;
      if (budget?.totalMs) state.longTaskTotalMs = budget.totalMs;
    },
    rpcCap: (method, cap) => {
      agent.oracleConfig.capOverrides.set(method, cap);
    },
    unhandledRpc: (pattern) => agent.oracleConfig.allowUnhandledRpc.push(pattern ?? /.^/),
    socketClose: () => {
      agent.oracleConfig.allowSocketClose = true;
    },
    duplicateRequest: () => {
      agent.oracleConfig.allowDuplicate = true;
    },
  };
}

function makeOracle(agent: FakeAgentServer, state: OracleState): Oracle {
  const all = (): Violation[] => [
    ...state.violations,
    ...agent.violations().map((v) => ({ kind: v.kind as OracleKind, detail: v.detail })),
  ];
  return {
    violations: () => all(),
    expectViolation: async (kind, pattern) => {
      const deadline = Date.now() + 10_000;
      for (;;) {
        const hit = all().find(
          (v) => v.kind === kind && (pattern === undefined || pattern.test(v.detail)),
        );
        if (hit) return;
        if (Date.now() > deadline) {
          throw new Error(
            `oracle ${kind}${pattern ? ` (${pattern})` : ''} did not fire; recorded so far: ${JSON.stringify(
              all(),
            )}`,
          );
        }
        await sleep(50);
      }
    },
    acknowledge: (kind, pattern) => {
      state.acknowledge(kind, pattern);
      agent.acknowledge(kind as AgentOracleKind, pattern);
    },
  };
}

/** Test-scoped fixtures; the worker-scoped `agent` is declared alongside. */
interface TestFixtures {
  oracleState: OracleState;
  allow: Allow;
  oracle: Oracle;
}

/** Worker-scoped fixtures: one fake agent server per Playwright worker. */
interface WorkerFixtures {
  agent: FakeAgentServer;
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
  agent: [
    async ({}, use) => {
      const server = await startFakeAgentServer();
      await use(server);
      await server.close();
    },
    { scope: 'worker' },
  ],
  oracleState: [
    async ({ agent }, use) => {
      // Auto: fresh agent state and a fresh page-side oracle registry for every test.
      await agent.reset();
      await use(new OracleState());
    },
    { auto: true },
  ],
  allow: async ({ agent, oracleState }, use) => {
    await use(makeAllow(agent, oracleState));
  },
  oracle: async ({ agent, oracleState }, use) => {
    await use(makeOracle(agent, oracleState));
  },
  page: async ({ agent, oracleState, context }, use) => {
    await context.addInitScript(CSP_PROBE);
    await context.addInitScript(LONGTASK_PROBE);
    // Before `newPage()`, so the fixture page is instrumented along with any
    // page a spec opens beside it. Null when coverage is off (`npm run coverage`).
    const coverage = pageCoverage(context);
    const page = await context.newPage();
    attachPageOracles(page, agent, oracleState);
    try {
      await use(page);
      // Checked before the page and context close.
      await finishOracles(page, agent, oracleState);
    } finally {
      // Collected before anything closes; a page a spec closed mid-test was
      // collected at its close.
      await coverage?.collect();
      await page.close().catch(() => undefined);
    }
  },
});

export { expect };

// ---------------------------------------------------------------------------
// settled()
// ---------------------------------------------------------------------------

/**
 * Resolves when the app is quiet. It exists for negative assertions ("exactly
 * one `session/new`", "no extra `session/load`"), which have no event to wait
 * on: a bare "click, then read the log" can pass before a loop's second
 * iteration runs. It resolves when all of these hold:
 *
 * 1. No app → agent request is in flight on any socket. Exempt are requests a
 *    fault hung, requests on a closed socket, and a `session/prompt` blocked on
 *    an agent-initiated request that waits for the user (a turn waiting at a
 *    permission card). A streaming turn is an in-flight `session/prompt`, so the
 *    pauses between its chunks do not count as quiet.
 * 2. No frame has crossed the wire in either direction for `quietWindowMs` of
 *    real time, which catches the follow-up requests an effect issues after a
 *    response.
 * 3. A `page.evaluate` round trip completes within `evaluateBoundMs`; if not,
 *    it throws the `renderer` oracle's message at once. Conditions 1 and 2 are
 *    then checked again.
 *
 * Everything comes from the raw-frame log and the page; the brain has no "busy"
 * hook. It throws if the app has not settled within `settleTimeoutMs`, naming
 * what is still in flight. Honest limit: a loop whose period exceeds the quiet
 * window escapes a single check; the RPC cap and the long-task oracle are the
 * backstops.
 */
export async function settled(page: Page, agent: FakeAgentServer): Promise<void> {
  const deadline = Date.now() + BUDGETS.settleTimeoutMs;
  for (;;) {
    const status = agent.settleStatus();
    if (status.inFlight.length === 0 && Date.now() - status.lastFrameT >= BUDGETS.quietWindowMs) {
      if (!(await rendererResponsive(page, BUDGETS.evaluateBoundMs))) {
        throw new Error(
          `[oracle: renderer] a page.evaluate round trip did not complete within ${BUDGETS.evaluateBoundMs}ms — the renderer appears wedged`,
        );
      }
      const after = agent.settleStatus();
      if (after.inFlight.length === 0 && Date.now() - after.lastFrameT >= BUDGETS.quietWindowMs) {
        return;
      }
    }
    if (Date.now() > deadline) {
      const methods = status.inFlight.map((r) => `${r.socket}:${r.method}`).join(', ');
      throw new Error(
        `[settled] the app did not settle within ${BUDGETS.settleTimeoutMs}ms; still in flight: ${methods || '(none)'}`,
      );
    }
    await sleep(BUDGETS.settlePollMs);
  }
}
