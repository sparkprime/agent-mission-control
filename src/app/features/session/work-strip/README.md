# work-strip

The strip of work the agent has started and not reported finished, between the
transcript and the plan panel: one chip per tool call or terminal this client
believes is running, its elapsed ticking beside it, and a count of what the
agent reports as background work that the timeline has no entity for (v2's
`state_update` `background` list — a subagent, a terminal from before this
view).

The chips are derived, not reported: each is a timeline entity the agent
already showed, so the strip needs no capability and reads the same on both
protocol versions. Only the count is protocol-reported. Nothing else is
listed — a call the client has stopped believing is running
(`docs/decisions/unreported-ends.md`) is confirmed by nothing, and pending
and paused calls have not started or are held. Elapsed times are measured
client-side (`docs/decisions/observed-timing.md`).

A chip jumps to its entity: it scrolls the transcript to the entity's
`data-key` anchor — the attribute the transcript's own reading-position
restore moves by — and opens the call's row by clicking it when it is closed.
The strip reaches the transcript's DOM rather than holding a shared service
because that is all the jump is: one scroll and one click.
