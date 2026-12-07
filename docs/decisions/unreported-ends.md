# Unreported ends are marked, never spun

## Context

An agent streams a tool call as running and then goes quiet: a wrapped CLI
that reports no tool metadata, an adapter that drops the final update, an
agent that dies mid-turn. A replay can end the same way, on a call the history
never finished. The row that spins forever is the UI claiming a belief it
does not hold: nothing has confirmed the call running for minutes, and
nothing ever will.

The client cannot ask. v1 has no state notification at all; v2 has
`state_update`, whose `background` list says what keeps running behind an
idle turn, but nothing answers "did this call end" for a call the agent
stopped mentioning.

## Decision

A running entity spins only while a live observation keeps the belief alive.
The belief ends at three boundaries, and each marks the entity
(`unconfirmedAt`, a client-side timestamp) rather than inventing an outcome —
the status stays exactly what the agent said, and the row shows a dashed
"no end reported" marker where the spinner was:

- **A turn's end.** An `activity` report of `idle` that does not list an
  entity as background work ends the belief in it. v2's `state_update`
  carries the agent's own list. v1's synthesised idle reports
  `background: []` — a v1 turn is request-scoped, so when the prompt response
  arrives, nothing of that turn can still be running; a request that dies
  with the socket reports `unknown` instead and marks nothing, because the
  turn may outlive the socket.
- **A replay's end.** `publishReplay` marks the entities the replayed history
  leaves unfinished, so a history that stops mid-call renders as an
  unfinished one, not a running one. A live update that follows — the agent
  still working — clears the mark and spins the row again.
- **The socket.** `SessionModel.markDisconnected` marks everything it
  believed was running, as the subagent registry does for its associations on
  connection loss. A reconnect rebuilds the model from replay, which re-marks
  by the rule above.

Any live update to a marked entity clears the mark: the agent is speaking
about the call again, so the belief is back. A `state_update` that *lists*
background work re-confirms what it names the same way.

The work strip (`features/session/work-strip/`) lists only confirmed-running
work, so a marked entity is not there either: the strip is what the client
believes, not what it was told once.

## Alternatives considered

- **Spin until the socket dies.** The failure this replaces: a row that
  claims activity forever, in replay too, where it can never be contradicted.
- **Invent a status.** "Cancelled" or "failed" is a lie the agent never said;
  the status shown stays the agent's word, and the marking is the client's.
- **Drop the call from the transcript.** It happened; the reader loses the
  work's input and locations for a bookkeeping problem on the agent's side.
- **Reconcile on every `idle`, v2 included, list or no list.** The v2 draft's
  `state_update` may omit `background`; an agent that says nothing about
  background work while idle is not asserting there is none, so the app
  reconciles only against a list the report actually carries — v1's
  synthesised report, and v2's when the agent sends one.