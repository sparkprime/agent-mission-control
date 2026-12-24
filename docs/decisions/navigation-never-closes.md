# Navigation never closes a session

## Context

A tab shows one session. Opening another releases the current one, and a released session keeps running on the agent. The protocol makes that awkward: in ACP, `session/close` is a stop, not a detach. The spec's `CloseSessionRequest` says the agent "MUST cancel any ongoing work related to the session as if `session/cancel` was called" and that, unlike cancel, closing "also stops the session's background work". An agent that implements the method faithfully interrupts the turn the moment it receives the close. opencode does, and advertises the capability.

ACP has no detach verb. A loaded session stays active on its connection until it is closed, and closing stops it. A UI that wants background sessions therefore has one wire choice: do not close them, and decide what to do about everything a still-active session sends.

## Decision

Releasing a session never sends `session/close`. `session/close` stays in `SessionApi`, where it describes what the agent can do, but nothing in the UI sends it: a session the user wants stopped is stopped by `cancel`. What release does instead is documented on `SessionStore.release`.

The one thing release does send is the empty-session delete (`session/delete`), per the `deleteEmptySessions` preference — and only for the case the feature exists for: a session this tab created that nothing was ever typed into. `OpenSession.cleanup` records it. Creation is this tab's to record, at `session/new`; its own prompts are recorded when sent; and the third leg — nobody _else_ typed into it — only the agent can witness, so it is granted where a replay the agent answered with nothing confirms it (or, for an agent that cannot replay, from this tab's own record of a session it created and never loaded). Every other open — in flight, failed, resumed without history, a session another route brought here — holds false by construction, so no future path has to remember to be careful: forgetting to attest fails safe, and a session this tab did not create can never become a candidate — a tab that merely visited never owns it. `release` still re-checks that nothing has happened since (no prompt from this tab, nothing in the model, no draft) before deleting.

The preference also asks before deleting by default (`ask`), a sent delete is deduplicated against superseded opens and logged to the console, and the guard is regression-tested: leaving a session whose open has not answered deletes nothing. A server restarting under a pending reopen once answered by deleting a session full of history; that open holds `cleanup: false`, and there is nothing left to forget.

What a still-active session sends while no view shows it:

- **Updates** keep arriving. No transcript is built for them, but the rail's title and time and the session's activity still refresh (`ConnectionRuntime`).
- **Requests** cannot be dropped, because the agent is blocked on each one. The connection holds them until a view opens the session again (`ConnectionRuntime`'s held requests).

## Alternatives considered

- **Close on navigation, per a literal reading of the capability.** Stops the agent's work mid-turn, which contradicts a released session continuing to run, and nothing asked the user.
- **Answer held requests automatically.** Rejecting a permission the user never saw decides the turn for them, and the agent may be mid-run; answering nothing leaves it waiting, which is recoverable by opening the session.
- **Surface held requests in the rail, favicon or a notification.** A released session waiting on input is invisible until the user opens it, and that is a real gap. The right shape needs design (a badge on the row, or attention for a session the tab is not showing), and the hold works without it; a follow-up can build on `ConnectionRuntime`'s held requests.
- **Ask the protocol for a detach verb.** A `session/detach` that ends the client's attachment without stopping the work would let agents free view state and stop sending updates that the tab discards. An RFD is the systematic fix; until one exists, not closing is the only wire behaviour that lets a released session keep running.
