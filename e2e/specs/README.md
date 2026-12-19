# e2e/specs

The tests themselves. Each file covers one feature area; each test is one small scenario, so a red test points at a flow. Specs import `test` from `../fixtures` (never from `@playwright/test`), seed their connections with `../support/seed` instead of driving the connection dialog (only `connections.spec.ts` does), and reach the UI through `../pages`.

## Areas

| File                                    | Area                                                                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `connections`                           | adding, testing, enabling and disabling connections; row states; server-down and reconnect; the dialog's backend types, authentication types and key storage |
| `ticket`                                | the ticket backend with acp-demux's names: the typed-credential-for-ticket exchange (Basic pair, shared Bearer key), one ticket per socket, the stated failure meanings (the minted-token half is `token-auth`) |
| `ticket-names`                          | the exchange's configurable names (endpoint, answer path, subprotocol prefix): a renamed server connects (empty prefix and endpoint included), a mismatch is stated, the dialog's Advanced section prefills, validates and saves them, and stored `acp-demux` and v9 connections migrate |
| `token-auth`                            | the token endpoint: the browser-sign-in mint, its per-URL cache, the re-mint on rejection, the stated failure meanings |
| `negotiation`                           | v1/v2 selection at connect, and the fallback and timeout branches                                                        |
| `rail`, `browse`                        | the rail tree and project derivation; the browse pane a name-only rail click opens                                       |
| `opening`, `navigation`                 | opening sessions by click, deep link, reload and new-session; back/forward, session rows as links, two tabs, unknown ids |
| `transcript`, `wire`                    | rendering of replayed and live turns; update patch semantics, driven through `agent.push`                                |
| `running`                              | running work and what the UI claims about it: the ticking elapsed, the strip, and the honest "no end reported" marks at a turn's, a replay's and a socket's end |
| `activity`                             | a session's status across views and reconnects: rail marks for unseen sessions, reopened models seeded from the last known truth, v1 inference from live evidence and its decay |
| `scroll`, `prompt-nav`, `long-sessions` | sticky-bottom and restored reading positions; stepping between prompts; large histories and re-replay                    |
| `composer`, `keyboard`                  | sending, stopping, attachments, slash popover; Enter/Esc/Tab behaviour                                                   |
| `drafts`                                | the unsent composer text as the browser's own state: kept on leave and reload, shared across tabs, and the cleanup paths  |
| `permissions`, `config`, `rename`       | permission cards and elicitation forms; config options, modes and commands; renaming a session                           |
| `subagents`                             | child sessions, announced (spec) and opencode-style (inferred from a tool call)                                          |
| `settings`                              | preferences, auto-connect, what a reload keeps (including the usage cache), unreadable or old storage; the two documents across two tabs (merge, conflict, per-tab isolation)                                              |
| `shell`                                 | the frame around the screens: rail visibility, its resize handle and bounds, the narrow-viewport drawer                  |
| `attention`                             | what a hidden tab signals: title prefix, OS notification; the live favicon status badge                                  |
| `security`                              | sanitisation, link hardening, remote-image gating, terminal output as text                                               |
| `button-styles`                         | hover paint of the shared button primitives, in both themes                                                              |
| `oracles`                               | proof that each generic oracle fires; not a feature area                                                                 |

A new area gets a new file. `oracles` and `button-styles` are not feature areas: one proves the harness, the other pins computed styles. `scroll` and `prompt-nav` are split from `transcript` because they need a long appended history and raised long-task budgets.

## Scenario kinds

Within an area, cover a **happy** path, a **degraded** path (a capability is missing, or the profile differs: `v1`, `v1-minimal`, `no-list`) and a **failure** path (an injected fault, see `e2e/fake-agent`). Not every area has all three; `keyboard`, for one, has no failure mode to inject.

Where behaviour is the same on both protocol versions, parametrise over the profile with a `for (const profile of ...)` loop around the `describe` and keep the user-visible assertions identical; a difference between the two is an adapter bug. This is done where the whole area is version-shaped (`transcript`, `long-sessions`, `subagents`, `permissions`). Elsewhere the default is `v2` and `v1` appears as a named degraded case.

## Conventions

- **Titles** say what the user sees. A `describe` for one profile ends in `(v1)`; a test that is only meaningful on a particular profile names it (`v1:`, `v1-minimal:`).
- **Waiting.** Wait on visible state with auto-waiting `expect`. Anything about what the app _sent_ is asserted from `agent.log`, and only after `await settled(page, agent)`, so "exactly one `session/new`" cannot pass before a runaway loop's second iteration. Take `agent.log.mark()` before the action and pass the mark to `count` when the area also traffics earlier calls. An exact-count assertion names every RPC the action may legitimately make (see the deep-link test in `opening.spec.ts`).
- **Declared exceptions.** A test that reloads or navigates away closes the app's socket on purpose and says so with `allow.socketClose()`. Likewise `allow.longTasks(...)` for a legitimately heavy replay, and `allow.csp()` / `allow.consoleError(...)` where the point is that the policy blocked something. Declare each in the test that needs it, not in a shared `beforeEach`.
- **Real time.** No spec installs `page.clock`: Playwright's fake clock was found not to reach the timers in the app's transport and SDK stream, so long timeouts (15 s `initialize`, 30 s `session/new`) and the jittered reconnect backoff are waited out in real time with a generous per-assertion `timeout`, asserting the user-visible result (a row turning `Connected`, an error pane). Do not assert on exact delays.
- **Principle exception.** Four specs alter a browser API, each a named exception to "no mocks below the DOM" because the real behaviour cannot be provoked or observed from outside the page: `settings.spec.ts` ("a quota error on write") patches `Storage.prototype.setItem`, and patches `window.Notification` to record the permission prompt; `attention.spec.ts` (hidden-tab signals) overrides `Document.prototype.visibilityState` — headless Chromium cannot hide a tab — and replaces `window.Notification` with a recorder; `activity.spec.ts` (the evidence decay) advances the wall clock the app reads (`Date.now`), because the decay window is real minutes the suite will not wait out — timers stay real, since the transport's timeouts need them. `button-styles` injects a style tag that freezes transitions; that changes timing, not an API.
