# e2e

The automated test suite: Playwright drives a real Chromium against the built app, and the app talks to a fake agent over a real WebSocket. The root README states the strategy; this level describes how a run is wired. Why the suite is end to end only, and what it cannot catch, is in [docs/decisions/e2e-instead-of-unit-tests.md](../docs/decisions/e2e-instead-of-unit-tests.md).

```
Playwright worker (Node)
├── worker-scoped fixture: FakeAgentServer   (in-process, http + ws on port 0)
│     one port; the URL path picks the profile: /v2 /v1 /v1-minimal /no-list
├── test code: calls the fake directly (agent.faults, agent.log, agent.push, ...)
└── browser, fresh context per test
      └── the app ── ws://127.0.0.1:<port>/<profile> ──▶ FakeAgentServer

one global static server over dist/, shared by every worker
```

- **The fake agent runs inside the worker process.** Test code and agent share a process, so the control API is plain typed method calls and there is no control channel or second port. Playwright transpiles the TypeScript itself, including the app's `RpcPeer` and `Transport` that the fake imports.
- **One server per worker, all profiles on one port.** Each worker starts its own server on port 0, so parallel workers never collide, and each profile keeps its own agent state. State is wiped before every test.
- **The app is served by a separate static server** (`static-server.mjs`, started by `webServer` in the config) over `dist/`, with an `index.html` fallback for client routes. It is stateless, so all workers share it, and it has no HMR socket to confuse socket assertions. The same build is also mounted at the Pages path with `index.html`'s `<base href>` rewritten, as the deployment build does (`--base-href`), so specs can drive the app in its deployed shape: served under a path, every URL it hands to the browser must carry it, and a deep route loads the app under the 404 status Pages gives it (`static-server.mjs` answers the mount the way Pages does).
- **Fresh `BrowserContext` per test, Chromium only, `retries: 0`.** Firefox and WebKit socket and timer behaviour is not exercised. Time is real; the browser clock is not faked.

## Two build legs

The suite runs against a production build, which is what users run, and against a development build served statically (not `ng serve`). The development build keeps Angular's dev-mode checks, such as `ExpressionChangedAfterItHasBeenChecked`, which the console-error oracle in `fixtures.ts` turns into failures. A production build strips them. CI runs both legs.

The leg is chosen by the build that fills `dist/`, not by the suite: `npm run e2e` builds production and `npm run e2e:dev` builds development. `AMC_E2E_APP=prod|dev` only labels the run (`support/config.ts`) and must match the build. Specs make the same assertions on both.

## Coverage

`npm run coverage` runs the development leg with Chromium V8 coverage on (`AMC_E2E_COVERAGE=1`) and writes `coverage/`: an interactive `index.html` with per-file, per-line coverage, and `never-loaded.txt`, the `src/app` TypeScript files no page of the run loaded — split, using the build's source maps, into runtime code the build emitted in a chunk no spec exercised (a spec away from coverage, or dead) and files the build emits nothing from at all (types only, or nothing references them). Without the env var the suite runs plain.

The Playwright workers are separate processes, so they cannot hand coverage to the teardown in memory: the global setup empties a shared cache under `coverage/`, every worker adds each page's V8 entries to it, and the global teardown generates the report (`support/coverage.ts`, wired in the config). The `page` fixture instruments every page its context creates — including one a spec opens beside it — and collects at that page's close.

Honest limits:

- **The development leg only.** The production build carries no source maps, so its coverage cannot be mapped back to `src/`.
- **Only what runs.** An uncovered branch is a lead, not a verdict: dead code and untested code read the same.
- **Types are invisible, never uncovered.** A type-only line in a mixed module defaults to covered in the line metrics — no emitted code maps onto it — and the statement, branch, function and byte metrics are computed from the emitted JavaScript, which contains no types at all. Every line in an uncovered list is emitted runtime code. A whole type-only module emits nothing and lands in `never-loaded.txt`, which coverage cannot judge.
- **No CSS.** Only JavaScript and TypeScript are collected.
- **Reference-level gaps are knip's.** `npm run deadcode` finds unused exports, files and dependencies; this run measures only what executed.

## Where things are

| Path                   | What                                                                                                                                            |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `playwright.config.ts` | Suite root: timeouts, parallelism, the static server, the coverage globals. `screenshots.config.ts` reuses it to regenerate `docs/screenshots`. |
| `fixtures.ts`          | The base `test` every spec imports: worker-scoped agent, the always-on oracles, `settled()`, the `allow` exceptions.                            |
| `fake-agent/`          | The fake agent: server, wire layer with faults and log, and the protocol brain. Its README has the details.                                     |
| `support/`             | Seeding the app's persisted state, constants shared across the suite, and the coverage collection `npm run coverage` drives.                    |
| `pages/`               | Page objects and the multi-region flows built from them.                                                                                        |
| `specs/`               | The specs, one file per feature area, plus the proof that each oracle fires.                                                                    |
| `screenshots/`         | The spec that produces the README screenshots; not part of the test run.                                                                        |
