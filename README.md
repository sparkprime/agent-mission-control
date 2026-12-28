# Mission Control

[![Mission Control](https://img.shields.io/badge/site-Mission%20Control-0e7c66)](https://sparkprime.github.io/agent-mission-control)

One browser UI for all your coding agents.

Mission Control talks to agents over the [Agent Client Protocol](https://agentclientprotocol.com) (ACP), so opencode, Claude Code, Codex and anything else that speaks ACP all look and behave the same. Conversations, tool calls, diffs, permissions and settings are the same everywhere. Changing agent doesn't mean learning a new interface.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/session-dark.png">
  <img alt="A session in Mission Control: connection, project and session rail on the left; transcript with tool calls, a diff and a plan on the right" src="docs/screenshots/session-light.png">
</picture>

## Strategy

- **The agent is the source of truth.** The browser stores only how to reach your agents, plus display preferences — and two small caches of what agents report but never replay: subagent parentage (opencode) and the last usage report per session. Two stored choices: the recent-models list — the model options you last picked per connection, which new sessions start on, because the model a session that does not exist yet should use is the one thing no agent can re-provide (`docs/decisions/recent-models.md`) — and a ticket-exchange key (the typed secret: a Basic password, a shared Bearer key), remembered in the shared document only behind the dialog's explicit _remember_ consent, and otherwise kept per tab (`docs/decisions/key-storage.md`). The unsent draft text per session is stored with them: ACP holds a session's words only once they are sent, so a message in progress is the browser's to keep, and a never-prompted session holding one is kept on leave rather than deleted (`docs/decisions/persisted-drafts.md`). That much is shared between tabs and merged when they disagree (`docs/decisions/multi-tab-persistence.md`); a tab's own view of the app (rail and block expansion, rail size) is per tab and never crosses. Sessions, history, plans and settings come from the agent, so a reload loses nothing the agent can re-provide. Opening a session, or reconnecting, replays it in full and replaces the in-memory model rather than patching it; a reopened model is seeded with the cached usage report, which the agent's own reports overwrite, and whose age the UI shows. What lives only in the tab's memory (queued image attachments, a permission prompt the agent does not re-issue, the record of a question this tab answered) is lost on reload, and the UI does not pretend otherwise.
- **Native ACP, no translation layer.** The UI's model is ACP's model. ACP v1 and v2 are both supported and are normalised once, at the edge, into one v2-shaped model; nothing above the protocol layer knows which version was negotiated.
- **Capability-driven.** The UI offers what an agent advertises, not what we know about that particular agent. A new harness gets a sensible experience without special-casing.
- **The ticket exchange is configuration, not a product.** ACP defines no way for a browser to authenticate a WebSocket, so a connection can use a ticket exchange — a credential `fetch`ed for a single-use ticket that the socket offers as a subprotocol. Its endpoint, answer path and subprotocol prefix are the connection's own settings, and acp-demux's values are only what a new connection starts with (`docs/decisions/ticket-exchange.md`).
- **Degrade, don't break.** Every optional protocol feature sits behind a capability check. A missing capability hides or disables UI with an explanation; it never produces an error. Unknown session updates, content blocks, config option types and tool kinds are kept and shown generically.
- **Agent output is untrusted.** Markdown is sanitised, remote resources are not fetched without a click, links are shown in full, and nothing the agent says can make the UI act on its own. A strict Content Security Policy backs this up.
- **Better than a console.** Rich markdown, collapsible thinking, one-line tool calls, real diffs, readable terminal output, inline permission prompts and image attachments.
- **Running work is honest.** Elapsed times are measured client-side (ACP has no timestamps) and shown ticking while they run; a call the agent never reported ending is marked "no end reported", never spun forever — at a turn's end, a replay's end or a socket loss — and the running-work strip lists only what the client still believes.
- **Leaving a session never closes it.** ACP has no detach verb and `session/close` interrupts a running turn on opencode, so a released session keeps running; only an empty, unprompted, draft-free one is deleted (`docs/decisions/navigation-never-closes.md`).
- **A v1 agent's running state is inferred, and honest about it.** v1 reports no activity, so a session shows `running` from live work evidence, decays to `unknown` when the evidence goes quiet, and `unknown` never blocks the composer (`docs/decisions/v1-session-state.md`).
- **The transcript is not virtualised.** Every entity is in the DOM and `content-visibility: auto` keeps off-screen ones cheap, so scroll restore, prompt navigation and find-in-page keep working (`docs/decisions/transcript-not-virtualized.md`).
- **Syntax highlighting uses Shiki's JavaScript engine,** so the CSP needs no `wasm-unsafe-eval` (`docs/decisions/shiki-js-engine.md`).
- **One session per view.** A navigable tree of every session on the left, one session on the right. Several sessions at once means several browser tabs, and session rows are real links so that works natively.
- **The rail is one folder tree.** A connection's projects nest under the folders of their paths, so every project sits where it lives on the host and every row behaves the same way: a chevron expands, a name navigates (`docs/decisions/one-rail-layout.md`).
- **Home is the queue.** The landing page leads with the sessions that need input or are running, then recent sessions and one-click starts in the most recently used directories — the by-recency ordering the rail's tree deliberately does not carry (`docs/decisions/one-rail-layout.md`).
- **A selected node has a page.** Clicking a connection or a directory opens its own view, which lists what is beneath it, so arriving somewhere shows what is there even where the rail is hidden (`docs/decisions/browse-lists-children.md`).
- **An expanded project previews its ten most recent sessions.** Hundreds of sessions per project made the tree unscannable beside its siblings; the full view is one click in, one collapse out, and never persists (`docs/decisions/rail-project-preview.md`).
- **`session/list` is the one hard requirement.** Projects are derived from listed sessions, so an agent that cannot list them is refused at connection time. Every other method is optional.
- **A session is created only by an explicit New session action,** never as a side effect of navigating. Clicking a connection or a project opens its page instead.
- **Forking acts at cursors, which are kept, not shown.** A v2 agent names positions its methods can act on (`cursor_update`, an unstable RFD); the model stores them and the transcript offers fork actions on the entities they anchor, with a cursorless Fork session in the menu for agents without them (`docs/decisions/fork-at-cursors.md`).
- **No project concept of our own.** ACP has none. A project is a distinct working directory on a connection, derived from the sessions the agent lists.
- **Plain Angular.** Standalone components, signals, zoneless, almost no RxJS. Streaming updates touch one signal, so a token re-renders one component, not the transcript.
- **Frontend only.** This is a static single-page app. Getting an ACP endpoint onto a `ws://` or `wss://` URL is the agent side's job.
- **GitHub Pages uses fragment routes.** A session link fetches the site's directory index and opens its route in the browser (`docs/decisions/session-url-identity.md`).

## Running it

```bash
npm install
npm start    # http://localhost:4200
```

Add a connection that points at an ACP WebSocket endpoint, and its projects and sessions appear in the rail.

> An ACP server can run commands on its host. Don't expose one without authentication or an `Origin` check.

## Repository map

Start at [src/app/app.routes.ts](src/app/app.routes.ts), which maps each URL to the screen that handles it.

```
src/app/core/acp/          protocol layer: transport, RPC, v1/v2 adapters, negotiation
src/app/core/state/        stores, reducers and the session model
src/app/core/persistence/  the browser-side state that survives a reload
src/app/features/          the screens: shell, rail, session, connections, settings
src/app/ui/                shared pieces: markdown, diffs, code blocks, ANSI output
e2e/                       Playwright end-to-end suite and the fake agent it drives
docs/decisions/            why things are the way they are, and what was rejected
docs/roadmap.md             what is intended but not built
```

`npm run lint`, `npm test` and `npm run screenshots` are the commands you'll want.

## Working on the code

Documentation lives in the code, in a hierarchy: every directory has a `README.md`, every file starts with a header comment, and symbols carry a comment only where their behaviour isn't obvious. Each level assumes you have read the levels above it on the path to the thing you are changing, so it adds detail and doesn't repeat what a parent already says. To learn an area, read the READMEs from the root down, then the file header, then the symbol.

When you add or change documentation:

- `npm run format` formats the Markdown with the code, and CI checks it.
- Put a fact at the most specific level where it is still true, and say it once. A rule about the whole protocol layer belongs in `src/app/core/acp/README.md`, not in `v1.ts`; a rule only `v1.ts` needs belongs in `v1.ts`.
- Don't cite a parent's text from below. Link to code (a path or a symbol name), never to a section number.
- Write as of now. Documentation says why things are the way they are, framed as advantages in the current world, never by reference to how they used to be: a reader joining today never saw the past state, and the reference stops explaining anything once nobody remembers it — "the `Set` mirror keeps the membership check O(1)" stands on its own, "the `Set` exists because replay was once quadratic" does not. No "used to", "previously", "the old X", "no longer" or "was added because"; "alternatives considered" are present options, not past ones. This holds for all documentation, not only `docs/decisions/`.
- Keep "why" and "what else we considered" out of the code. They go in [docs/decisions/](docs/decisions/), and the code links to the record where it helps explain behaviour.
- A strange decision in the code gets a line in Strategy above.

### Tests

The automated suite is end to end: [e2e/playwright.config.ts](e2e/playwright.config.ts) is its root. The tests drive a real browser against a fake agent. Its strategy:

- **No mocks below the DOM.** Real clicks, router, change detection and a real WebSocket. Only the _agent_ is fake, and it runs inside the test worker so tests can control it directly. The named exceptions are the browser-API patches: the storage-quota and notification-permission specs in `settings.spec.ts`, the hidden-tab signals of `attention.spec.ts`, which override `document.visibilityState` because headless Chromium cannot hide a tab, and the decay clock of `activity.spec.ts`, which advances `Date.now` because the suite will not wait out real minutes of silence.
- **Generic oracles on every test.** Console errors, CSP violations, off-origin requests, long tasks, unexpected socket closes, runaway request loops and a wedged renderer all fail the test by name, with no per-spec opt-in. Specs can only declare named exceptions.
- **Robust, not deterministic.** Random ids, real time and parallel workers. Specs find things by what a user sees and wait on visible state. Retries are off, so a flake is a bug, in the test or the app.
- **No test-only behaviour in the app.** No test hooks or test-mode branches, and the CSP stays on.
- **The fake mimics real agents, by hand.** It only knows what maintainers have taught it. When a real harness behaves in a way the fake doesn't, the maintainer extends the fake and adds a spec for it.
- **Coverage by feature area.** Each area is exercised on the happy path, a degraded path and a failing path. Where v1 and v2 should look identical to the user, the same spec runs on both.

Dead code and test gaps are two signals, from two tools, and each answers what the other cannot:

- **`npm run deadcode`** (knip, [knip.json](knip.json)) — the reference level: a file, export, type or dependency that nothing imports. Delete it, or un-export a symbol that is merely over-visible. A static import graph cannot see runtime behaviour, so it complements the coverage run rather than replacing it.
- **`npm run coverage`** — the execution level: code that is referenced and emitted, but that no spec exercised. Builds the development leg (the production build carries no source maps), collects Chromium V8 coverage across the workers and writes `coverage/` — an interactive per-line report plus `never-loaded.txt`, the app files no page loaded ([e2e/README.md](e2e/README.md) has the wiring).

An uncovered branch is a lead, not a verdict: untested code and dead code read the same until triaged as "write the spec" or "delete the branch".

## License

See [LICENSE](LICENSE).
