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

- **A turn's end.** An `idle` activity report that does not list an entity
  as background work. v2's `state_update` carries the agent's own list; v1's
  synthesised idle reports an empty one, because a v1 turn is request-scoped.
  A report that carries no list marks nothing.
- **A replay's end.** The entities the replayed history leaves unfinished, so
  a history that stops mid-call renders as an unfinished one.
- **The socket.** Everything the model believed was running.

The mechanism is in `session.model.ts` (`reconcileActivity`,
`publishReplay`, `markDisconnected`) and the v1 synthesis in
`core/acp/protocol/v1.ts`.

Any live update to a marked entity clears the mark: the agent is speaking
about the call again, so the belief is back. A `state_update` that _lists_
background work re-confirms what it names the same way.

The work strip (`features/session/work-strip/`) lists only confirmed-running
work, so a marked entity is not there either: the strip is what the client
believes, not what it was told once.

## Alternatives considered

- **Spin until the socket dies.** A row that claims activity forever, in
  replay too, where nothing can ever contradict it.
- **Invent a status.** "Cancelled" or "failed" is a lie the agent never said;
  the status shown stays the agent's word, and the marking is the client's.
- **Drop the call from the transcript.** It happened; the reader loses the
  work's input and locations for a bookkeeping problem on the agent's side.
- **Treat every `idle` as the end of all unlisted work, v2 included, list or
  no list.** The v2 draft's `state_update` may omit `background`; an agent
  that says nothing about background work while idle is not asserting there is
  none. An `idle` report is reconciled only when it carries a list: v1's
  synthesised report always does, and v2's does when the agent sends one.
