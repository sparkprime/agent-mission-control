# End-to-end tests instead of unit and component tests

## Context

The failures that matter in this app only exist end to end: they appear when the real router, zoneless change detection, signals, effects and a WebSocket run together against an agent — an effect that re-triggers itself and creates a session per pass, a reconnect that storms the agent with callbacks, a page that goes unresponsive while a long session replays. A unit, reducer, adapter or component test cannot see any of them, because each one fakes the very layer the failure lives on, so a suite made only of those passes while the app misbehaves in front of a user.

The suite therefore detects the class of failure generally rather than aiming at instances of it. The next failure will not look like the last, so there are no regression traps for specific bugs — only generic oracles and assertions on visible state.

## Decision

The automated suite is a Chromium Playwright suite against a fake agent over a real WebSocket (`e2e/`; its strategy is in the root README). It is the whole automated suite — there is no unit, reducer, adapter or component layer beneath it — and `npm test` runs it. Everything it covers, it covers the way a user meets it: real clicks, real navigation, real change detection, a real socket.

## Trade-offs

- **No recorded-traffic replays.** The fake agent is written by hand and knows only what maintainers have taught it; nothing in the suite replays bytes captured from a real harness. When a real harness behaves differently, the fake is extended and a spec added.
- **Internal properties are covered only indirectly.** Properties with no user-visible form — "one event writes exactly one signal", "timeline array identity is kept", "replay stays linear" — surface as a slow or janky page through the long-task oracle and the long-session specs, and root-causing starts from there.
- **Slow feedback.** A failing run takes minutes, not seconds.

## What the suite will not catch

- **Real-harness drift.** The fake speaks only what we know. Manual runs against the real harnesses remain the tripwire, and each finding becomes fake behaviour plus a spec.
- **Unimagined action sequences.** There is no fuzzing or randomised exploration. The generic oracles and the feature-area matrix widen what a hand-written scenario can detect, no more.
- **Visual regressions.** No screenshot comparison. The README screenshots are regenerated, not compared.
- **Behaviour outside Chromium.** Firefox and WebKit socket and timer behaviour is untested.
- **`RpcPeer` self-consistency.** The fake reuses the app's `RpcPeer`, so a bug symmetric on both sides can pass. The independent raw-frame log mitigates this but does not eliminate it.

## Alternatives considered

- **A unit and component suite alongside this one.** It fakes the rails the failures run on — router, store, effects, socket — so it cannot detect them, while every internal refactor costs it upkeep too: the same features would be covered twice, once by specs that can see the failure and once by specs that cannot.
- **Component tests with a faked router and store.** The same blind spot at a smaller scale.
