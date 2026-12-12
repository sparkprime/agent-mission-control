# Navigation never closes a session

## Context

A tab shows one session. Opening another releases the current one, and the README promises that a released session keeps running on the agent. That promise has a protocol-level catch: in ACP, `session/close` is a stop, not a detach. The spec's `CloseSessionRequest` says the agent "MUST cancel any ongoing work related to the session as if `session/cancel` was called" and that, unlike cancel, closing "also stops the session's background work". An agent that implements the method faithfully — opencode does, and advertises the capability — interrupts the turn the moment it receives the close.

For a while, releasing a session sent `session/close` whenever the agent advertised it, under the assumption that closing was what a view does when it walks away. Against opencode, navigating to another session killed the agent's work mid-turn: the session showed up as interrupted on the agent's own UI, and nothing had asked the user.

The protocol has no detach verb. A loaded session stays active on its connection until it is closed, and closing stops it. So a UI that wants background sessions has only one wire choice available: do not close them, and decide what to do about everything a still-active session sends.

## Decision

Releasing a session sends nothing that stops work. `SessionStore.release` unsubscribes the view, hands any request the view was still showing to its connection to hold, and deletes the session only when it was never prompted, is still empty, holds no draft in this browser (the `deleteEmptySessions` preference; `persisted-drafts.md`) — and its open completed: a load that fails leaves an empty model, which is the failure's artifact rather than the agent's report of the session, so the tab that never saw the session does not know it to be empty and deletes nothing on that evidence. `session/close` stays in `SessionApi`, where it describes what the agent can do, but nothing in the UI sends it: a session the user wants stopped is stopped by `cancel`.

What a still-active session sends while no view shows it:

- **Updates** flow as before and are dropped, as they always were for non-open sessions; the rail's title and time still refresh.
- **Requests** are the part that cannot be dropped, because the agent is blocked on each one. The connection holds them: requests that arrive with no subscriber, and the ones a released view handed back, are kept per session and re-attached to the model when a view opens the session again. A withdrawal (`$/cancel_request`) or an out-of-band elicitation completion prunes a held request; a socket drop clears them all, because the asks died with the socket on the agent's side.

The one release path that still deletes is the empty unprompted session with no draft, which by definition has no work to stop and nothing unsent waiting in the composer.

## Alternatives considered

- **Close on navigation, per a literal reading of the capability.** Stops the agent's work, which is the opposite of what the UI promises for a released session. This is the behaviour that was replaced.
- **Answer held requests automatically.** Rejecting a permission the user never saw decides the turn for them, and the agent may be mid-run; answering nothing leaves it waiting, which is recoverable by opening the session.
- **Surface held requests in the rail, favicon or a notification.** A released session waiting on input is invisible until the user happens to open it, and that is a real gap. The right shape needs design (a badge on the row, or attention for a session the tab is not showing), and the hold itself works without it; the follow-up can build on `ConnectionRuntime`'s held requests.
- **Ask the protocol for a detach verb.** A `session/detach` that ends the client's attachment without stopping the work would give agents a place to free view state and stop sending updates, which the do-not-close choice now keeps flowing. An RFD is the systematic fix; until one exists, not closing is the only wire behaviour that keeps the promise.
